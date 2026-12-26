import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  ArrowUpToLine,
  CircleCheck,
  CirclePause,
  CircleAlert,
  Clock3,
  ListVideo,
  LoaderCircle,
  LocateFixed,
  Pause,
  Play,
  Square,
  X,
} from 'lucide-react'
import { background, type ManualTask, type TaskKind, type TaskTarget } from './background.ts'
import { actionLabels } from './automationPlan.ts'
import { mediaAgent, mediaSummary, shotVideoAgent } from './media.ts'
import { safeError, type WorkflowQueue } from './automationQueue.ts'
import type { WorkflowJob, WorkflowAction } from './automationTypes.ts'
import type { Project } from './types.ts'
import { Modal } from './ui.tsx'
import './tasks.css'

export type VisitTask = TaskTarget & { id?: string; desk?: boolean; review?: boolean }
const resources = { gpu: '显卡', text: '文字模型', cloudImage: '云端生图' }
const states = {
  queued: '排队中',
  running: '制作中',
  pausing: '暂停中',
  paused: '已暂停',
  stopping: '停止中',
  completed: '已完成',
  cancelled: '已停止',
  blocked: '受阻',
  failed: '失败',
  interrupted: '已中断',
}
const kinds: Record<WorkflowAction, TaskKind> = {
  generate_script: 'body',
  generate_assets: 'image',
  generate_storyboard: 'shots',
  generate_frames: 'frames',
  generate_voice: 'sound',
  generate_video: 'video',
  generate_audio: 'sound',
  postprocess: 'sound',
  review_shot: 'video',
  repair_shot: 'video',
  export_episode: 'export',
  auto_direct: 'video',
}
type Row = {
  id: string
  state: keyof typeof states
  title: string
  target: TaskTarget
  detail: string
  percent?: number
  model?: string
  since: number
  manual?: ManualTask
  agent?: WorkflowJob
}
const filters = ['全部', '进行中', '待处理', '已结束']
const group = (state: Row['state']) => {
  if (state === 'completed' || state === 'cancelled') return 3
  if (['failed', 'blocked', 'paused', 'interrupted'].includes(state)) return 2
  return 1
}
function fromAgent(job: WorkflowJob, p: Project): Row {
  const { projectId, episode, shot, action } = job.request
  const pos = shot ?? Number(job.progress.match(/镜头\s*(\d+)/)?.[1])
  const shots = p.episodes[episode - 1]?.shots
  const shotId = job.shotId ?? shots?.[pos - 1]?.id
  const stage = job.stages.find((s) => !job.keys.includes('stage:' + s)) ?? action
  const kind = kinds[stage]
  const currentShot = shots?.find((s) => s.id === shotId)
  const model =
    job.state === 'running' || job.state === 'pausing'
      ? stage === 'generate_video' || stage === 'repair_shot'
        ? (currentShot?.pendingRun?.model ?? mediaSummary(shotVideoAgent(p, currentShot), 'video'))
        : stage === 'generate_assets' || stage === 'generate_frames'
          ? mediaSummary(mediaAgent(p, 'image'), 'image')
          : undefined
      : undefined
  const percent = job.progress.match(/(\d+)%/)?.[1]
  return {
    id: job.jobId,
    state: job.state,
    title: actionLabels[action],
    target: { projectId, episode, shotId, kind, panel: stage === 'postprocess' ? 'post' : undefined },
    model,
    detail: job.error || job.progress,
    agent: job,
    since: job.created,
    percent: job.state === 'completed' ? 100 : percent ? Number(percent) : undefined,
  }
}

function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(s / 60)
  return m > 0 ? m + ' 分 ' + (s % 60) + ' 秒' : s + ' 秒'
}

export function TaskCenter({
  projects,
  queue,
  close,
  visit,
  configure,
}: {
  projects: Project[]
  queue?: WorkflowQueue
  close: () => void
  visit: (target: VisitTask) => void
  configure: () => void
}) {
  useSyncExternalStore(background.subscribe, background.snapshot)
  const [filter, setFilter] = useState(0)
  const [scope, setScope] = useState('')
  const [now, tick] = useState(Date.now)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const byId = new Map(projects.map((p) => [p.id, p]))
  const rows: Row[] = background.records.map((m) => ({ ...m, target: m, manual: m }))
  const queued = queue?.jobs.filter((j) => j.state === 'queued') ?? []
  for (const j of queue?.jobs ?? []) {
    const p = byId.get(j.request.projectId)
    if (p) rows.push(fromAgent(j, p))
  }
  const scoped = rows.filter(
    ({ target }) => byId.has(target.projectId) && (!scope || scope === target.projectId),
  )
  const counts = filters.map((_, i) => scoped.filter((r) => !i || group(r.state) === i).length)
  const visible = scoped.filter((r) => !filter || group(r.state) === filter)
  const position = (row: Row) => {
    if (group(row.state) !== 1) return 0
    if (row.agent?.state === 'queued') return queued.indexOf(row.agent) + 1
    return background.position(row.manual?.id ?? row.target.projectId)
  }
  visible.sort((a, b) => group(a.state) - group(b.state) || position(a) - position(b) || b.since - a.since)
  async function control(job: WorkflowJob, op: 'pause_job' | 'resume_job' | 'top') {
    if (!queue) return
    setNotice('')
    try {
      if (op === 'top') await queue.moveQueued(job.jobId, 'top')
      else await queue.call(op, { jobId: job.jobId })
    } catch (e) {
      setNotice(safeError(e))
    }
  }
  return (
    <Modal wide title="任务中心" close={close}>
      <div className="task-center">
        <div className="row wrap spread">
          <nav aria-label="任务状态" className="row">
            {filters.map((name, i) => (
              <button key={name} aria-pressed={filter === i} onClick={() => setFilter(i)}>
                {name} <span>{counts[i]}</span>
              </button>
            ))}
          </nav>
          <select aria-label="筛选任务项目" value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">全部项目</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>
        {notice && (
          <p role="status" className="warn">
            {notice}
          </p>
        )}
        <section className="task-rows">
          {!visible.length && (
            <div className="tasks-empty">
              <ListVideo size={28} />
              <b>{rows.length ? '没有符合条件的任务' : '暂无制作任务'}</b>
              <small>生成分镜、视频、配音或导出成片后，可在这里查看进度。</small>
            </div>
          )}
          {visible.map((row) => {
            const { agent, manual, target, state, percent } = row
            const { projectId, episode, shotId } = target
            const project = byId.get(projectId)!
            const shot =
              episode && shotId
                ? (project.episodes[episode - 1]?.shots.findIndex((s) => s.id === shotId) ?? -1) + 1
                : 0
            const asset = target.assetId ? project.assets.find((a) => a.id === target.assetId) : undefined
            const handle = manual && background.byId(manual.id)
            const place = position(row)
            const waitingFor = place && agent?.state !== 'queued' ? resources[manual?.slot ?? 'gpu'] : ''
            const active = group(state) === 1
            const problem = group(state) === 2 && state !== 'paused'
            const Icon = active
              ? place
                ? Clock3
                : LoaderCircle
              : state === 'completed'
                ? CircleCheck
                : problem
                  ? CircleAlert
                  : CirclePause
            const elapsed = manual
              ? (manual.ended ?? manual.pausedAt ?? now) - manual.since - manual.pausedMs
              : queue!.elapsed(agent!)
            const eta =
              active && !place && percent && percent < 100 && elapsed > 1500
                ? (elapsed * (100 - percent)) / percent
                : 0
            const canControl = queue?.canControl(projectId)
            return (
              <article key={row.id} data-task-id={row.id}>
                <div className="row spread wrap">
                  <div className="row task-title">
                    <Icon size={17} className={active && !place ? 'spin' : problem ? 'warn' : ''} />
                    <b>{row.title}</b>
                    <small>{agent ? 'Agent' : manual?.desk ? '工作台' : '手动'}</small>
                  </div>
                  <b className={problem ? 'warn' : place ? 'waiting' : active ? 'live' : ''}>
                    {place
                      ? (waitingFor ? '等待' + waitingFor : '排队中') + ' · 第 ' + place + ' 位'
                      : states[state]}
                  </b>
                </div>
                <div className="task-location">
                  {project.title}
                  {episode ? ' · 第 ' + episode + ' 集' : ''}
                  {shot ? ' · 镜头 ' + shot : ''}
                  {asset && ' · ' + [asset.name, asset.variant].filter(Boolean).join(' · ')}
                  {row.model && ' · ' + row.model}
                </div>
                <p>{state === 'pausing' ? '当前步骤完成并保存后暂停' : row.detail}</p>
                {active && <progress aria-label="任务进度" max={100} value={percent} />}
                <div className="row wrap spread">
                  <small>
                    {percent !== undefined && <strong>{percent}%　</strong>}
                    {active ? '已用 ' : '用时 '}
                    {duration(elapsed)}
                    {eta > 0 && ' · 预计剩余 ' + duration(eta)}
                  </small>
                  <div className="row wrap">
                    <button className="btn" onClick={() => visit(target)}>
                      <LocateFixed size={14} />
                      定位
                    </button>
                    {place > 1 && (
                      <button
                        className="btn"
                        disabled={!!agent && !canControl}
                        onClick={() =>
                          agent?.state === 'queued'
                            ? void control(agent, 'top')
                            : background.prioritize(manual?.id ?? projectId)
                        }
                      >
                        <ArrowUpToLine size={14} />
                        置顶
                      </button>
                    )}
                    {handle && manual?.pausable && (state === 'running' || state === 'queued') && (
                      <button className="btn" onClick={() => handle.pause()}>
                        <Pause size={14} />
                        暂停
                      </button>
                    )}
                    {handle && (state === 'paused' || state === 'pausing') && (
                      <button className="btn" onClick={() => handle.resume()}>
                        <Play size={14} />
                        继续
                      </button>
                    )}
                    {handle && manual?.kind !== 'receipt' && (
                      <button className="btn" disabled={state === 'stopping'} onClick={() => handle.stop()}>
                        <Square size={13} />
                        停止
                      </button>
                    )}
                    {manual && manual.kind !== 'receipt' && !active && (problem || state === 'cancelled') && (
                      <button
                        className="btn"
                        disabled={!background.canBegin(projectId) || !!queue?.locked(projectId)}
                        onClick={() => visit({ ...target, review: true })}
                      >
                        核对重试
                      </button>
                    )}
                    {agent && state !== 'completed' && (
                      <button
                        className="btn"
                        disabled={!canControl || state === 'pausing'}
                        title={!canControl ? '请在 Agent 接入设置中共享本项目并允许提交任务' : undefined}
                        onClick={() => void control(agent, active ? 'pause_job' : 'resume_job')}
                      >
                        {active ? '暂停' : state === 'blocked' ? '重试' : '继续'}
                      </button>
                    )}
                    {manual && !handle && (
                      <button
                        className="icon-btn"
                        title="移除任务记录"
                        onClick={() => background.clear(row.id)}
                      >
                        <X />
                      </button>
                    )}
                  </div>
                </div>
                {agent && (
                  <details>
                    <summary>查看记录</summary>
                    <pre>{[agent.output, ...agent.notes, agent.jobId].filter(Boolean).join('\n')}</pre>
                  </details>
                )}
              </article>
            )
          })}
        </section>
        <footer className="row spread wrap">
          <small>收起后任务继续。导出时请保持窗口可见。重启后需手动继续或核对重试。</small>
          {queue && (
            <button className="soft" onClick={configure}>
              Agent 接入设置
            </button>
          )}
        </footer>
        <button className="btn" onClick={close}>
          收起任务中心
        </button>
      </div>
    </Modal>
  )
}
