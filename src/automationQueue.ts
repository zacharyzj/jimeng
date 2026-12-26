import { loadAgentDefaults } from './agentSettings.ts'
import { h3Model, mediaAgent, shotVideoAgent, wan14Model, wanSoundModel } from './media.ts'
import { emptyEpisode, episodeTargetSeconds, makeProject, presets } from './project.ts'
import {
  actionLabels,
  assertReadyForExport,
  autoActions,
  ledgerAfterRename,
  projectView,
  selected,
  stageView,
  summary,
} from './automationPlan.ts'
import type { Connections } from './api.ts'
import type { Project } from './types.ts'
import {
  workflowActions,
  type WorkflowRequest,
  type WorkflowContext,
  type WorkflowLedger,
  type WorkflowJob,
  type Access,
} from './automationTypes.ts'

type LocalService = 'comfyui' | 'h3' | 'wan14' | 'wan-sound'
type Host = {
  projects: () => Project[]
  ledger: (id: string) => WorkflowLedger | undefined
  busy: (id: string) => boolean
  connections: () => Connections | undefined
  refreshConnections?: () => Promise<Connections | undefined>
  startLocalService?: (service: LocalService) => Promise<Connections | undefined>
  cancelPending?: (runId: string) => Promise<{ state: string; detail?: string }>
  persist: (p: Project, ledger: WorkflowLedger) => Promise<void>
  exportFile: (blob: Blob, job: WorkflowJob, filename: string) => Promise<string>
  run: (p: Project, ctx: WorkflowContext) => Promise<Project>
  withGpu?: (id: string, signal: AbortSignal, work: () => Promise<Project>) => Promise<Project>
  external: (p: Project, r: WorkflowRequest) => boolean
  changed: () => void
}
export const disabledAccess: Access = { scope: '', write: false, external: false, overwrite: false }
const closed = '请先在幕序「Agent 任务」开启本机 MCP。'
const blocked = '工程未共享或已删除。'
const stale = '工程已更改。请重新读取分镜和计划，使用新的 requestId。'
const pause = new Error('暂停')
// Agent and manual jobs share a GPU queue only for local inference. Remote
// artwork and offline previews can run alongside a different project's render.
function needsLocalGpu(p: Project, r: WorkflowRequest) {
  switch (r.action) {
    case 'generate_assets':
    case 'generate_frames':
      return mediaAgent(p, 'image').provider === 'comfyui'
    case 'generate_video':
    case 'repair_shot':
      return selected(p, r).some((s) => s.pendingRun || shotVideoAgent(p, s).provider === 'comfyui')
    case 'generate_voice':
    case 'postprocess':
      return true
    default:
      return false
  }
}
const stable = (o: object) => JSON.stringify(o, Object.keys(o).sort())
const inFlight = (j: WorkflowJob) => ['running', 'pausing', 'queued'].includes(j.state)
const sanitize = (s: string) =>
  s
    .replace(/data:[^,\s]+,[\w+\/=-]+/gi, '[媒体]')
    .replace(/(bearer\s+|(?:api[_-]?key|token)\s*[:=]\s*)\S+/gi, '$1***')
    .slice(0, 600)
export function safeError(e: unknown) {
  return e instanceof Error ? sanitize(e.message) : '任务失败，请查看桌面工作室。'
}
export function jobView(j: WorkflowJob) {
  const { request, keys, base, shotId, ...status } = j
  const { instruction, ...input } = request
  return { ...input, ...status, checkpoints: keys.length }
}

export class WorkflowQueue {
  host: Host
  access = disabledAccess
  jobs: WorkflowJob[] = []
  private executing?: WorkflowJob
  private startedAt = 0
  private controller?: AbortController
  private waitingForGpu = false
  private savingProject?: string
  private admitting = new Set<WorkflowJob>()
  private serial = Promise.resolve()
  private writes = Promise.resolve()
  constructor(host: Host) {
    this.host = host
    for (const p of host.projects()) {
      for (const j of host.ledger(p.id)?.jobs || []) {
        const job = structuredClone(j)
        // Opening a workspace never resubmits a render or restarts paid work.
        if (inFlight(job)) {
          job.state = 'paused'
          job.progress = '此前已中断，可从检查点继续'
        }
        this.jobs.push(job)
      }
    }
    this.jobs.sort((a, b) => a.created - b.created)
  }
  locked(id: string) {
    return (
      this.savingProject === id ||
      this.executing?.request.projectId === id ||
      this.jobs.some((j) => j.request.projectId === id && inFlight(j))
    )
  }
  private visible(id: string) {
    return (
      this.access.scope === '*' ||
      this.access.scope === id ||
      (this.access.scope === 'new' && !!this.host.ledger(id)?.createdBy)
    )
  }
  canControl(id: string) {
    return this.access.write && this.visible(id)
  }
  elapsed(job: WorkflowJob) {
    return job === this.executing && (job.state === 'running' || job.state === 'pausing')
      ? Math.max(job.elapsedMs, Math.round(performance.now() - this.startedAt))
      : job.elapsedMs
  }
  private project(id: string) {
    const p = this.host.projects().find((p) => p.id === id)
    if (!p || !this.visible(id)) throw Error(blocked)
    return p
  }
  private requireWrite(overwrite = false) {
    if (!this.access.write) throw Error('当前是只读模式，请在幕序允许提交制作任务。')
    if (overwrite && !this.access.overwrite) throw Error('未授权替换已有成果，请先在幕序允许返工。')
  }
  private check(p: Project, r: WorkflowRequest) {
    this.requireWrite(r.overwrite)
    if (!this.access.external && this.host.external(p, r))
      throw Error(actionLabels[r.action] + '需要项目配置的联网模型。请在幕序允许外部调用，或更改项目设置。')
  }
  // Queue updates, shot media and the new checkpoint share one IndexedDB write.
  private async persist(j: WorkflowJob, next?: Project, key?: string) {
    const id = j.request.projectId
    const work = this.writes.then(async () => {
      const current = this.host.projects().find((p) => p.id === id)
      if (!current || this.host.busy(id)) throw Error('工程正在编辑或未保存，请稍后重试。')
      if (next && (next.id !== id || j.base !== current.updated)) throw Error(stale)
      const p = next ? { ...next, updated: Math.max(Date.now(), current.updated + 1) } : current
      const existing = this.host.ledger(id)
      const copy = structuredClone(j)
      copy.updated = Date.now()
      if (key && !copy.keys.includes(key)) copy.keys.push(key)
      if (next) copy.base = p.updated
      const jobs = (existing?.jobs || []).filter((old) => old.jobId !== j.jobId)
      jobs.push(copy)
      await this.host.persist(p, { ...existing, jobs })
      j.keys = copy.keys
      j.base = copy.base
      j.updated = copy.updated
    })
    this.writes = work.catch(() => {})
    await work
    this.host.changed()
  }
  private async persistProject(previous: Project, next: Project) {
    const id = next.id
    const work = this.writes.then(async () => {
      this.requireWrite()
      const current = this.project(id)
      if (this.host.busy(id) || this.locked(id)) throw Error('工程正在编辑或执行任务，请稍后重试。')
      if (current.updated !== previous.updated) throw Error(stale)
      const saved: Project = { ...next, updated: Math.max(Date.now(), current.updated + 1) }
      const existing = this.host.ledger(id)
      this.savingProject = id
      try {
        this.host.changed()
        await this.host.persist(saved, existing ? ledgerAfterRename(current, saved, existing) : { jobs: [] })
      } finally {
        this.savingProject = undefined
        this.host.changed()
      }
      return saved
    })
    this.writes = work.then(
      () => {},
      () => {},
    )
    return work
  }
  configure(access: Access) {
    const revoked = this.access.external && !access.external
    this.access = { ...access }
    for (const j of this.jobs)
      if (inFlight(j)) {
        if (
          !revoked &&
          this.visible(j.request.projectId) &&
          access.write &&
          (!j.request.overwrite || access.overwrite)
        )
          continue
        if (j === this.executing) {
          j.state = 'pausing'
          this.controller?.abort()
        } else j.state = 'paused'
      }
    this.host.changed()
  }
  private serialized<T>(work: () => Promise<T> | T): Promise<T> {
    const result = this.serial.then(work)
    this.serial = result.then(
      () => {},
      () => {},
    )
    return result
  }
  call(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.serialized(() => this.dispatch(name, args))
  }
  // Only queued jobs have a run order. Restart always restores them paused.
  moveQueued(jobId: string, position: 'up' | 'top' = 'top'): Promise<void> {
    return this.serialized(() => {
      this.requireWrite()
      const queued = this.jobs.filter((j) => j.state === 'queued' && this.visible(j.request.projectId))
      const index = queued.findIndex((j) => j.jobId === jobId)
      if (index < 0) throw Error('只能调整仍在排队的任务。')
      if (index === 0) return
      const job = queued[index]
      const before = queued[position === 'top' ? 0 : index - 1]
      this.jobs.splice(this.jobs.indexOf(job), 1)
      this.jobs.splice(this.jobs.indexOf(before), 0, job)
      this.host.changed()
    })
  }
  private async dispatch(name: string, args: Record<string, unknown>) {
    if (!this.access.scope) throw Error(closed)
    const all = this.host.projects().filter((p) => this.visible(p.id))
    const jobs = this.jobs.filter((j) => all.some((p) => p.id === j.request.projectId))
    const id = String(args.projectId)
    const state = this.host.connections()?.media?.comfyui
    if (name === 'get_studio_status') {
      const conn = (await this.host.refreshConnections?.()) ?? this.host.connections()
      const comfy = conn?.media?.comfyui
      return {
        access: this.access,
        providers: conn?.providers ?? {},
        media: conn?.media
          ? {
              frameInspector: !!conn.media.frameInspector,
              antigravityImage: !!conn.media.antigravityImage,
              codexImage: !!conn.media.codexImage,
              comfyui: comfy
                ? {
                    ready: !!comfy.ready,
                    port: comfy.port,
                    detail: comfy.detail,
                    canStart: !!comfy.canStart,
                    canStartH3: !!comfy.canStartH3,
                    canStart14: !!comfy.canStart14,
                    canStartSound: !!comfy.canStartSound,
                    images: comfy.images,
                    videos: comfy.videos,
                  }
                : undefined,
            }
          : undefined,
      }
    }
    if (name === 'start_local_service') {
      this.requireWrite()
      if (!this.host.startLocalService) throw Error('当前运行环境不支持通过 MCP 启动本机服务。')
      const service = args.service as LocalService
      const conn = await this.host.startLocalService(service)
      const comfy = conn?.media?.comfyui
      return {
        service,
        ready:
          service === 'h3'
            ? !!comfy?.videos?.[h3Model.id]?.ready
            : service === 'wan14'
              ? !!comfy?.videos?.[wan14Model.id]?.ready
              : service === 'wan-sound'
                ? !!comfy?.videos?.[wanSoundModel.id]?.ready
                : !!comfy?.port,
        comfyui: comfy
          ? {
              ready: !!comfy.ready,
              port: comfy.port,
              detail: comfy.detail,
              images: comfy.images,
              videos: comfy.videos,
            }
          : undefined,
      }
    }
    if (name === 'list_projects')
      return { projects: all.map(summary), access: this.access, styles: presets.map((s) => s.name) }
    if (name === 'list_jobs')
      return jobs
        .filter((j) => !args.projectId || j.request.projectId === id)
        .slice(-100)
        .reverse()
        .map(jobView)
    if (['get_job_status', 'pause_job', 'resume_job'].includes(name)) {
      const j = jobs.find((j) => j.jobId === args.jobId)
      if (!j) throw Error('找不到此任务。')
      if (name === 'get_job_status') return jobView(j)
      this.requireWrite()
      if (name === 'pause_job') {
        if (j === this.executing && inFlight(j)) {
          j.state = 'pausing'
          if (this.waitingForGpu) this.controller?.abort()
        } else if (j.state === 'queued') {
          j.state = 'paused'
          await this.persist(j)
        }
      } else if (j.state === 'blocked' || j.state === 'paused') {
        const p = this.project(j.request.projectId)
        this.requireWrite(j.request.overwrite)
        if (j === this.executing || this.host.busy(p.id)) throw Error('项目正在保存，请稍后再试。')
        if (j.base !== p.updated) {
          // A title-only edit advances the durable checkpoint in the same write.
          const saved = this.host.ledger(p.id)?.jobs.find((item) => item.jobId === j.jobId)
          if (saved?.base !== p.updated) throw Error(stale)
          j.base = saved.base
        }
        j.state = 'queued'
        j.error = undefined
        this.admitting.add(j)
        try {
          await this.persist(j)
        } catch (e) {
          j.state = 'blocked'
          throw e
        } finally {
          this.admitting.delete(j)
        }
        this.kick()
      }
      this.host.changed()
      return jobView(j)
    }
    const requestId = String(args.requestId)
    if (name === 'create_project') {
      this.requireWrite()
      if (!['*', 'new'].includes(this.access.scope)) throw Error('当前仅共享指定工程，不允许新建。')
      const fingerprint = stable(args)
      const previous = all.find((p) => this.host.ledger(p.id)?.createdBy?.requestId === requestId)
      if (previous) {
        if (this.host.ledger(previous.id)?.createdBy?.fingerprint !== fingerprint)
          throw Error('同一 requestId 的参数不同。')
        return summary(previous)
      }
      const style = args.style ? presets.find((s) => s.name === args.style) : presets[0]
      if (!style) throw Error('未知风格，请通过 list_projects 查看可选风格。')
      const defaults = loadAgentDefaults()
      const project = {
        ...makeProject({
          title: String(args.title),
          prompt: String(args.idea),
          ratio: String(args.ratio || '9:16'),
          audience: '中国大陆观众',
          style,
          agents: defaults.agents,
          references: [],
          episodes: Array.from({ length: Number(args.episodes || 1) }, emptyEpisode),
          episodeMinutes: typeof args.episodeMinutes === 'number' ? args.episodeMinutes : undefined,
        }),
        ...defaults,
      }
      await this.host.persist(project, { createdBy: { requestId, fingerprint }, jobs: [] })
      return summary(project)
    }
    const p = this.project(id)
    if (name === 'update_project') {
      this.requireWrite()
      if (this.host.busy(id) || this.locked(id)) throw Error('工程正在编辑或执行任务，请稍后重试。')
      const next: Project = { ...p }
      if (typeof args.title === 'string') next.title = args.title.trim()
      if (typeof args.ratio === 'string') next.ratio = args.ratio
      if (typeof args.episodeMinutes === 'number') next.episodeMinutes = args.episodeMinutes
      if (typeof args.style === 'string') {
        const style = presets.find((s) => s.name === args.style)
        if (!style) throw Error('未知风格，请通过 list_projects 查看可选风格。')
        next.style = style
      }
      const saved = await this.persistProject(p, next)
      return summary(saved)
    }
    const episode = Number(args.episode) || undefined
    const shot = Number(args.shot) || undefined
    if (name === 'get_project') return projectView(p, episode, shot, state)
    if (!episode) throw Error('需要指定集数。')
    if (name === 'cancel_pending_video') {
      this.requireWrite()
      if (!shot) throw Error('需要指定镜头序号。')
      if (this.host.busy(id) || this.locked(id)) throw Error('工程正在编辑或执行任务，请稍后重试。')
      const target = selected(p, { episode, shot })[0]
      if (!target.pendingRun)
        return { cleared: false, state: 'none', message: '该镜没有待找回的本机任务。' }
      const runId = target.pendingRun.id
      if (!this.host.cancelPending) throw Error('无法确认取消结果，已保留原任务记录。')
      const result = await this.host.cancelPending(runId)
      if (result.state === 'done') {
        return {
          cleared: false,
          runId,
          state: 'done',
          message: '原任务已完成，请调用 generate_video 找回成片，未丢弃已有结果。',
        }
      }
      if (!['cancelled', 'failed', 'missing'].includes(result.state))
        return { cleared: false, runId, state: result.state, message: '尚未确认任务结束，已保留原任务记录。' }
      // A user can edit while the local renderer handles cancellation. Apply only
      // to the same receipt on the same shot, preserving even a reordered episode.
      const current = this.project(id)
      const original = current.episodes[episode - 1]?.shots.find((s) => s.id === target.id)
      if (original?.pendingRun?.id !== runId) throw Error(stale)
      const next: Project = {
        ...current,
        episodes: current.episodes.map((ep, i) =>
          i !== episode - 1
            ? ep
            : {
                ...ep,
                shots: ep.shots.map((s) => (s === original ? { ...s, pendingRun: undefined } : s)),
              },
        ),
      }
      await this.persistProject(current, next)
      return { cleared: true, runId, state: result.state, message: '已放弃原任务，可重新生成该镜。' }
    }
    if (name === 'update_shot') {
      this.requireWrite()
      if (!shot) throw Error('需要指定镜头序号。')
      if (this.host.busy(id) || this.locked(id)) throw Error('工程正在编辑或执行任务，请稍后重试。')
      const target = selected(p, { episode, shot })[0]
      if (target.pendingRun) throw Error('该镜有待找回的本机任务，请先找回或放弃原任务。')
      const updated = { ...target }
      let visualChanged = false
      let timingChanged = false
      if (typeof args.camera === 'string' && args.camera !== updated.camera) {
        updated.camera = args.camera.trim()
        visualChanged = true
      }
      if (typeof args.description === 'string' && args.description !== updated.description) {
        updated.description = args.description.trim()
        visualChanged = true
      }
      if (typeof args.dialogue === 'string' && args.dialogue !== updated.dialogue) {
        updated.dialogue = args.dialogue
        visualChanged = true
      }
      if (typeof args.expectation === 'string') {
        const val = args.expectation.trim() || undefined
        if (val !== updated.expectation) {
          updated.expectation = val
          visualChanged = true
        }
      }
      if (typeof args.seconds === 'number' && args.seconds !== updated.seconds) {
        updated.seconds = args.seconds
        timingChanged = true
      }
      if (typeof args.tier === 'string') {
        updated.tierOverride = args.tier === 'auto' ? undefined : (args.tier as 'standard' | 'premium')
      }
      if (typeof args.beatCue === 'string') updated.beatCue = args.beatCue.trim() || undefined
      if (typeof args.transition === 'string') updated.transition = args.transition.trim() || undefined
      if (visualChanged && (updated.firstFrame || updated.keyFrame)) updated.framesOutdated = true
      if ((visualChanged || timingChanged) && updated.video) updated.videoOutdated = true
      const next: Project = {
        ...p,
        episodes: p.episodes.map((ep, i) =>
          i !== episode - 1
            ? ep
            : { ...ep, shots: ep.shots.map((s) => (s.id === target.id ? updated : s)) },
        ),
      }
      const saved = await this.persistProject(p, next)
      return stageView(saved, updated, shot, state)
    }
    if (name === 'plan_episode') {
      const steps = autoActions(p, { episode, shot })
      const shots = selected(p, { episode, shot })
      const targetSeconds = p.audioPlan ? Math.round(p.audioPlan.duration) : episodeTargetSeconds(p.episodeMinutes)
      return {
        projectId: id,
        episode,
        shot,
        ...(p.episodeMinutes ? { episodeMinutes: p.episodeMinutes } : {}),
        ...(targetSeconds ? { targetSeconds } : {}),
        ...(p.audioPlan ? { audioBpm: p.audioPlan.bpm, audioFile: p.audioPlan.fileName } : {}),
        currentSeconds: shots.reduce((n, s) => n + s.seconds, 0),
        steps: steps.map((action) => ({
          action,
          label: actionLabels[action],
          external: this.host.external(p, { projectId: id, requestId: 'plan', episode, shot, action }),
        })),
        items: shots.map((s, i) => stageView(p, s, shot || i + 1, state)),
        write: this.access.write,
        externalAllowed: this.access.external,
        autoRetries: 1,
      }
    }
    if (!workflowActions.some((a) => a === name)) throw Error('未支持的工具。')
    const r = { ...args, action: name } as WorkflowRequest
    const old = jobs.find((j) => j.request.requestId === requestId)
    if (old) {
      if (stable(old.request) !== stable(r)) throw Error('该 requestId 已绑定其他参数，请核实原任务。')
      return jobView(old)
    }
    const items = selected(p, r)
    if (this.host.busy(id)) throw Error('请等待当前项目完成编辑并保存。')
    const stages = r.action === 'auto_direct' ? autoActions(p, r) : [r.action]
    for (const action of stages) this.check(p, { ...r, action })
    const j: WorkflowJob = {
      jobId: crypto.randomUUID(),
      request: r,
      shotId: shot ? items[0].id : undefined,
      created: Date.now(),
      updated: Date.now(),
      elapsedMs: 0,
      base: p.updated,
      state: 'queued',
      progress: '排队中',
      notes: [],
      keys: [],
      stages,
    }
    this.jobs.push(j)
    this.admitting.add(j)
    this.host.changed()
    try {
      await this.persist(j)
    } catch (e) {
      this.jobs.splice(this.jobs.indexOf(j), 1)
      this.host.changed()
      throw e
    } finally {
      this.admitting.delete(j)
    }
    this.kick()
    return jobView(j)
  }
  private kick() {
    if (this.executing) return
    const job = this.jobs.find((j) => j.state === 'queued')
    if (!job || this.admitting.has(job)) return
    this.executing = job
    void this.execute(job).finally(() => {
      this.executing = undefined
      this.controller = undefined
      this.host.changed()
      this.kick()
    })
  }
  private async runStage(p: Project, ctx: WorkflowContext, boundary: () => void) {
    if (!this.host.withGpu || !needsLocalGpu(p, ctx.request)) return this.host.run(p, ctx)
    this.waitingForGpu = true
    try {
      ctx.progress(actionLabels[ctx.request.action] + ' · 等待本机资源')
      return await this.host.withGpu(p.id, ctx.signal, () => {
        this.waitingForGpu = false
        ctx.signal.throwIfAborted()
        boundary()
        this.check(p, ctx.request)
        ctx.connections = this.host.connections()
        ctx.progress(actionLabels[ctx.request.action])
        return this.host.run(p, ctx)
      })
    } finally {
      this.waitingForGpu = false
    }
  }
  private async execute(j: WorkflowJob) {
    const r = j.request
    this.startedAt = performance.now() - j.elapsedMs
    const controller = (this.controller = new AbortController())
    const tick = () => {
      j.elapsedMs = Math.round(performance.now() - this.startedAt)
    }
    const boundary = () => {
      tick()
      if (j.state === 'pausing' || !this.visible(r.projectId) || !this.access.write) throw pause
    }
    const note = (text: string) => {
      j.notes = [...j.notes.slice(-39), sanitize(text)]
      this.host.changed()
    }
    const progress = (text: string) => {
      tick()
      j.progress = sanitize(text)
      this.host.changed()
    }
    try {
      j.state = 'running'
      const initial = this.project(r.projectId)
      if (j.keys.length && j.base !== initial.updated) throw Error(stale)
      if (j.shotId && selected(initial, r)[0]?.id !== j.shotId) throw Error(stale)
      j.base = initial.updated
      await this.persist(j)
      for (const action of j.stages) {
        boundary()
        if (j.keys.includes('stage:' + action)) continue
        const p = this.project(r.projectId)
        const request = { ...r, action }
        this.check(p, request)
        if (action === 'export_episode' && r.action === 'auto_direct') {
          const shots = selected(p, r)
          assertReadyForExport(shots)
          const uncertain = shots.filter((s) => s.takeState !== 'approved').length
          if (uncertain) note(uncertain + ' 个镜头未取得导演明确通过，导出供预览。')
        }
        progress(actionLabels[action])
        const keyFor = (key: string) => action + ':' + key
        const started = performance.now()
        const ctx: WorkflowContext = {
          request,
          signal: controller.signal,
          connections: this.host.connections(),
          note,
          progress,
          done: (key) => j.keys.includes(keyFor(key)),
          save: async (project, label) => {
            progress(label)
            await this.persist(j, project)
          },
          checkpoint: async (project, key, label) => {
            progress(label)
            await this.persist(j, project, keyFor(key))
            boundary()
          },
          exportFile: async (blob, filename) => {
            if (!j.output) j.output = await this.host.exportFile(blob, j, filename)
          },
        }
        const result = await this.runStage(p, ctx, boundary)
        note(actionLabels[action] + ' · ' + ((performance.now() - started) / 1000).toFixed(1) + ' 秒')
        tick()
        await this.persist(j, result, 'stage:' + action)
      }
      j.state = 'completed'
      progress('已完成')
    } catch (e) {
      const paused = e === pause || controller.signal.aborted
      j.state = paused ? 'paused' : 'blocked'
      j.error = paused ? undefined : safeError(e)
      progress(paused ? '已暂停，保留完成项' : '受阻')
    }
    tick()
    try {
      await this.persist(j)
    } catch (e) {
      j.state = 'blocked'
      j.error = '进度未保存。' + safeError(e)
    }
  }
}
