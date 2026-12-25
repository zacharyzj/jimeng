import { loadAgentDefaults } from './agentSettings.ts'
import { emptyEpisode, makeProject, presets } from './project.ts'
import {
  actionLabels,
  assertReadyForExport,
  autoActions,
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

type Host = {
  projects: () => Project[]
  ledger: (id: string) => WorkflowLedger | undefined
  busy: (id: string) => boolean
  connections: () => Connections | undefined
  persist: (p: Project, ledger: WorkflowLedger) => Promise<void>
  exportFile: (blob: Blob, job: WorkflowJob, filename: string) => Promise<string>
  run: (p: Project, ctx: WorkflowContext) => Promise<Project>
  external: (p: Project, r: WorkflowRequest) => boolean
  changed: () => void
}
export const disabledAccess: Access = { scope: '', write: false, external: false, overwrite: false }
const closed = '请先在幕序「Agent 任务」开启本机 MCP。'
const blocked = '工程未共享或已删除。'
const stale = '工程已更改。请重新读取分镜和计划，使用新的 requestId。'
const pause = new Error('暂停')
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
  private controller?: AbortController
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
  call(name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = this.serial.then(() => this.dispatch(name, args))
    this.serial = result.then(
      () => {},
      () => {},
    )
    return result
  }
  private async dispatch(name: string, args: Record<string, unknown>) {
    if (!this.access.scope) throw Error(closed)
    const all = this.host.projects().filter((p) => this.visible(p.id))
    const jobs = this.jobs.filter((j) => all.some((p) => p.id === j.request.projectId))
    const id = String(args.projectId)
    const state = this.host.connections()?.media?.comfyui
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
        if (j === this.executing && inFlight(j)) j.state = 'pausing'
        else if (j.state === 'queued') {
          j.state = 'paused'
          await this.persist(j)
        }
      } else if (j.state === 'blocked' || j.state === 'paused') {
        const p = this.project(j.request.projectId)
        if (j.base !== p.updated) throw Error(stale)
        this.requireWrite(j.request.overwrite)
        if (j === this.executing || this.host.busy(p.id)) throw Error('项目正在保存，请稍后再试。')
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
        }),
        ...defaults,
      }
      await this.host.persist(project, { createdBy: { requestId, fingerprint }, jobs: [] })
      return summary(project)
    }
    const p = this.project(id)
    const episode = Number(args.episode) || undefined
    const shot = Number(args.shot) || undefined
    if (name === 'get_project') return projectView(p, episode, shot, state)
    if (!episode) throw Error('需要指定集数。')
    if (name === 'plan_episode') {
      const steps = autoActions(p, { episode, shot })
      return {
        projectId: id,
        episode,
        shot,
        steps: steps.map((action) => ({
          action,
          label: actionLabels[action],
          external: this.host.external(p, { projectId: id, requestId: 'plan', episode, shot, action }),
        })),
        items: selected(p, { episode, shot }).map((s, i) => stageView(p, s, shot || i + 1, state)),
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
  private async execute(j: WorkflowJob) {
    const r = j.request
    const clock = performance.now()
    const controller = (this.controller = new AbortController())
    const startMs = j.elapsedMs
    const tick = () => {
      j.elapsedMs = startMs + Math.round(performance.now() - clock)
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
        const result = await this.host.run(p, {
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
        })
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
