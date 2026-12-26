// Manual work belongs to a project, not to the tab currently displaying it.
// Store only enough information to find an interrupted job. Never replay a
// provider request, prompt, cloud ticket or in-memory callback on startup.
export type TaskKind =
  | 'export'
  | 'sound'
  | 'frames'
  | 'video'
  | 'image'
  | 'shots'
  | 'outline'
  | 'body'
  | 'analyze'
  | 'chat'
  | 'receipt'

export type TaskTarget = {
  projectId: string
  kind: TaskKind
  episode?: number
  shotId?: string
  assetId?: string
  panel?: 'sound' | 'post'
  batch?: boolean
  remaining?: string[]
  imageMode?: 'single' | 'pair' | 'sample'
}
type Options = Omit<TaskTarget, 'projectId'> & {
  title: string
  model?: string
  gpu?: boolean
  pausable?: boolean
  reveal?: () => void
}
export type ManualTask = TaskTarget & {
  id: string
  title: string
  model?: string
  state:
    | 'running'
    | 'queued'
    | 'pausing'
    | 'paused'
    | 'stopping'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'interrupted'
  detail: string
  since: number
  ended?: number
  percent?: number
  pausable?: boolean
  pausedMs: number
  pausedAt?: number
}
type Waiter = { projectId: string; enter: () => void }

const prefix = 'muxu.work.v1.'
const limit = 50
const failure = (e: unknown) => (e instanceof Error ? e.message : '任务失败，请重试。')

export class BackgroundTasks {
  private listeners = new Set<() => void>()
  private live = new Map<string, TaskHandle>()
  private waiting: Waiter[] = []
  private occupied = false
  private revision = 0
  records: ManualTask[] = []
  notify?: (message: string) => void
  blocked?: (id: string) => boolean
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  snapshot = () => this.revision
  changed() {
    this.revision++
    for (const listen of this.listeners) listen()
  }
  current(id: string) {
    return this.live.get(id)
  }
  get active() {
    return this.live.size
  }
  stop(id: string) {
    this.current(id)?.stop()
  }
  begin(projectId: string, options: Options) {
    if (this.live.has(projectId) || this.blocked?.(projectId)) {
      this.notify?.('该项目正在制作，请在任务中心查看进度。')
      return
    }
    const { reveal, gpu, ...fields } = options
    const entry: ManualTask = {
      ...fields,
      projectId,
      id: crypto.randomUUID(),
      since: Date.now(),
      state: 'running',
      detail: '准备中',
      pausedMs: 0,
    }
    const task = new TaskHandle(this, entry, reveal)
    this.live.set(projectId, task)
    this.records.unshift(entry)
    this.remember(entry)
    this.changed()
    return task
  }
  async run(projectId: string, options: Options, work: (task: TaskHandle) => Promise<string | void>) {
    const task = this.begin(projectId, options)
    if (!task) return
    let error: string | undefined
    let result: string | void = undefined
    try {
      if (options.gpu) await task.step({}, true)
      task.signal.throwIfAborted()
      result = await work(task)
    } catch (e) {
      if (!task.signal.aborted) error = failure(e)
    } finally {
      task.end(error, result || undefined)
      if (options.kind !== 'receipt') {
        const status = task.signal.aborted ? '已停止' : error ? '失败，请在任务中心查看详情' : '已完成'
        this.notify?.(options.title + ' · ' + status)
      }
    }
  }
  finish(task: TaskHandle) {
    const record = task.record
    if (this.current(record.projectId) !== task) return
    this.live.delete(record.projectId)
    this.remember(record)
    this.trim()
    this.changed()
  }
  private trim() {
    let count = 0
    this.records = this.records.filter((record) => {
      if (!record.ended || ++count <= limit) return true
      this.forget(record.id)
      return false
    })
  }
  private forget(id: string) {
    try {
      localStorage.removeItem(prefix + id)
    } catch {
      /* Storage may be unavailable. */
    }
  }
  clear(id: string) {
    if (!this.records.some((record) => record.id === id && record.ended)) return
    this.records = this.records.filter((record) => record.id !== id || !record.ended)
    this.forget(id)
    this.changed()
  }
  remember(record: ManualTask) {
    if (record.state === 'completed' || record.state === 'cancelled' || record.kind === 'receipt') {
      this.forget(record.id)
      return
    }
    const { id, projectId, title, kind, episode, shotId, assetId, since, panel, batch, ended, percent } =
      record
    try {
      localStorage.setItem(
        prefix + id,
        JSON.stringify({
          id,
          projectId,
          title,
          kind,
          episode,
          shotId,
          assetId,
          since,
          panel,
          batch,
          remaining: record.remaining,
          imageMode: record.imageMode,
          ended,
          percent,
          updated: Date.now(),
        }),
      )
    } catch {
      /* Losing a navigation hint must never interrupt production. */
    }
  }
  restore(ids: Set<string>) {
    try {
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(prefix)) continue
        try {
          const data = JSON.parse(localStorage.getItem(key) || 'null')
          if (
            !data ||
            prefix + data.id !== key ||
            !ids.has(data.projectId) ||
            typeof data.title !== 'string' ||
            (data.remaining !== undefined &&
              (!Array.isArray(data.remaining) ||
                !data.remaining.every((id: unknown) => typeof id === 'string'))) ||
            !Number.isFinite(data.since) ||
            !Number.isFinite(data.updated) ||
            this.records.some((job) => job.id === data.id)
          )
            continue
          this.records.push({
            ...data,
            state: data.ended ? 'failed' : 'interrupted',
            ended: data.updated,
            pausedMs: 0,
            detail: '上次任务未完成，请核对已保存的结果和原任务状态后再继续。',
          })
        } catch {
          /* Ignore malformed records individually. */
        }
      }
      this.records.sort((a, b) => b.since - a.since)
      this.trim()
      this.changed()
    } catch {
      /* Private browsing may disable storage. */
    }
  }

  // Manual and Agent work share one local GPU slot. A paused batch gives
  // the slot back between shots. Network-only and export work need no slot.
  position(id: string) {
    return this.waiting.findIndex((item) => item.projectId === id) + 1
  }
  prioritize(id: string) {
    const pos = this.position(id)
    if (pos < 2) return
    this.waiting.unshift(...this.waiting.splice(pos - 1, 1))
    this.changed()
  }
  acquire(id: string, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const cancel = () => {
        this.waiting = this.waiting.filter((item) => item !== waiter)
        this.changed()
        reject(signal.reason)
      }
      const waiter = {
        projectId: id,
        enter: () => {
          signal.removeEventListener('abort', cancel)
          this.occupied = true
          let released = false
          resolve(() => {
            if (released) return
            released = true
            this.occupied = false
            this.waiting.shift()?.enter()
            this.changed()
          })
        },
      }
      if (!this.occupied) return waiter.enter()
      signal.addEventListener('abort', cancel, { once: true })
      this.waiting.push(waiter)
      this.changed()
    })
  }
  async withGpu<T>(id: string, signal: AbortSignal, work: () => Promise<T>) {
    const release = await this.acquire(id, signal)
    try {
      signal.throwIfAborted()
      return await work()
    } finally {
      release()
    }
  }
}

export class TaskHandle {
  controller = new AbortController()
  signal = this.controller.signal
  record: ManualTask
  reveal?: () => void
  private owner: BackgroundTasks
  private release?: () => void
  private waiting?: AbortController
  private wake?: () => void
  constructor(owner: BackgroundTasks, record: ManualTask, reveal?: () => void) {
    this.owner = owner
    this.record = record
    this.reveal = reveal
  }
  progress(detail: string, percent?: number) {
    const r = this.record
    if (r.ended || (r.detail === detail && (percent === undefined || percent === r.percent))) return
    r.detail = detail
    if (percent !== undefined) r.percent = Math.min(100, Math.max(0, Math.floor(percent)))
    this.owner.changed()
  }
  pause() {
    if (!this.record.pausable || !['running', 'queued'].includes(this.record.state)) return
    this.record.state = 'pausing'
    this.waiting?.abort()
    this.owner.changed()
  }
  resume() {
    if (this.record.state !== 'paused' && this.record.state !== 'pausing') return
    this.record.state = 'running'
    this.wake?.()
    this.owner.changed()
  }
  stop() {
    if (this.record.ended || this.signal.aborted) return
    this.record.state = 'stopping'
    this.controller.abort()
    this.wake?.()
    this.owner.changed()
  }
  async step(
    fields: Partial<
      Pick<ManualTask, 'episode' | 'shotId' | 'assetId' | 'model' | 'percent' | 'detail' | 'remaining'>
    >,
    gpu: boolean,
  ) {
    this.release?.()
    this.release = undefined
    this.signal.throwIfAborted()
    const r = this.record
    Object.assign(r, fields)
    this.owner.remember(r)
    for (;;) {
      if (r.state === 'pausing') {
        r.state = 'paused'
        r.pausedAt = Date.now()
        await new Promise<void>((resolve) => {
          this.wake = resolve
          this.owner.changed()
        })
        this.wake = undefined
        r.pausedMs += Date.now() - r.pausedAt
        r.pausedAt = undefined
        this.signal.throwIfAborted()
      }
      if (!gpu) break
      r.state = 'queued'
      const wait = (this.waiting = new AbortController())
      try {
        this.release = await this.owner.acquire(r.projectId, AbortSignal.any([this.signal, wait.signal]))
      } catch (err) {
        if (!wait.signal.aborted) throw err
      } finally {
        this.waiting = undefined
      }
      this.signal.throwIfAborted()
      if (!wait.signal.aborted) break
      this.release?.()
      this.release = undefined
    }
    r.state = 'running'
    this.owner.changed()
  }
  end(error?: string, detail?: string) {
    const r = this.record
    if (r.ended) return
    r.ended = Date.now()
    r.state = this.signal.aborted ? 'cancelled' : error ? 'failed' : 'completed'
    r.detail = this.signal.aborted ? error || '已停止，保留已完成的结果。' : error || detail || '制作完成'
    if (r.state === 'completed') r.percent = 100
    this.release?.()
    this.release = undefined
    this.owner.finish(this)
  }
}

export const background = new BackgroundTasks()
