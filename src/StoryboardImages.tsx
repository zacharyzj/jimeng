import { useState } from 'react'
import type { Project, Shot } from './types.ts'
import { mediaAgent, mediaReady, mediaSummary } from './media.ts'
import type { Connections } from './api.ts'
import { Modal } from './ui.tsx'

export type FrameScope = { episodes: number[]; id?: string; remaining?: string[] }
export type FrameStep = { index: number; pos: number; id: string; kind: 'first' | 'key' }
export function frameSteps(p: Project, scope: FrameScope, replace = false) {
  const steps: FrameStep[] = []
  const remaining = scope.remaining && new Set(scope.remaining)
  for (const index of scope.episodes) {
    p.episodes[index]?.shots.forEach((shot, pos) => {
      if (scope.id && shot.id !== scope.id) return
      const target = { id: shot.id, index, pos }
      if ((!remaining || remaining.has(shot.id + ':first')) && (!shot.firstFrame || replace))
        steps.push({ ...target, kind: 'first' })
      if ((!remaining || remaining.has(shot.id + ':key')) && (!shot.keyFrame || replace))
        steps.push({ ...target, kind: 'key' })
    })
  }
  return steps
}

export function storyboardService(p: Project, connections?: Connections) {
  const agent = mediaAgent(p, 'image')
  const ready = agent.provider !== 'demo' && mediaReady(agent, 'image', connections)
  const enabled = ready && (p.storyFrames ?? p.agents.director !== 'demo')
  const local = agent.provider === 'comfyui'
  const label = mediaSummary(agent, 'image', connections)
  const textOnly =
    (local && agent.model !== 'flux-2-klein-4b') ||
    (agent.provider === 'custom' && !connections?.media?.customImage?.references)
  const notice = ready
    ? label +
      ' · ' +
      (textOnly ? '只发送画面描述。' : '发送画面描述和最多两张参考图，含可用的角色、场景、风格或首帧。') +
      (local ? '本机逐张生成。' : '每张可能消耗额度或产生费用。')
    : '请在「助手分工 → 图片生成」中选择可用的图片服务。'
  return { ready, enabled, local, notice, label }
}
export function StoryboardImages({
  scope,
  p,
  connections,
  close,
  start,
  configure,
}: {
  scope: FrameScope
  p: Project
  connections?: Connections
  close: () => void
  start: (jobs: FrameStep[]) => void
  configure: () => void
}) {
  const all = frameSteps(p, scope, true)
  const missing = frameSteps(p, scope)
  const [replace, setReplace] = useState(!!scope.id && !missing.length)
  const [first, setFirst] = useState(true)
  const [key, setKey] = useState(true)
  const jobs = (replace ? all : missing).filter((j) => (j.kind === 'first' ? first : key))
  const { ready, notice } = storyboardService(p, connections)
  const n = jobs.filter((j) => j.kind === 'first').length
  const target =
    scope.id && all.length
      ? '第 ' + (all[0].index + 1) + ' 集 · 镜头 ' + (all[0].pos + 1)
      : scope.episodes.length === 1
        ? '第 ' + (scope.episodes[0] + 1) + ' 集'
        : '全部分镜'
  return (
    <Modal title="确认生成分镜画面" close={close}>
      <div className="stack">
        <strong>
          {scope.remaining ? '上次未完成的画面' : target} · {new Set(all.map((j) => j.id)).size} 个镜头
        </strong>
        <label className="row">
          <input type="checkbox" checked={first} onChange={(e) => setFirst(e.target.checked)} />
          首帧 · 镜头开始时的构图
        </label>
        <label className="row">
          <input type="checkbox" checked={key} onChange={(e) => setKey(e.target.checked)} />
          关键帧 · 动作最重要的瞬间
        </label>
        {scope.id && all.length !== missing.length && (
          <label className="row">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
            重画已有画面，包含手动指定的首帧
          </label>
        )}
        <small>
          {replace ? '生成成功后逐张替换，保留已有视频。' : '只补缺失的画面，保留已有图片和视频。'}
          不调用视频模型。
        </small>
        <small className="warn">{notice}</small>
        <b>
          首帧 {n} 张 · 关键帧 {jobs.length - n} 张
        </b>
        {!ready ? (
          <button className="btn" onClick={configure}>
            检查图片生成设置
          </button>
        ) : (
          <button className="primary" disabled={!jobs.length} onClick={() => start(jobs)}>
            生成 {jobs.length} 张
          </button>
        )}
      </div>
    </Modal>
  )
}

export function StoryImages({ shot }: { shot: Shot }) {
  const [preview, show] = useState<'first' | 'key'>()
  if (!shot.firstFrame && !shot.keyFrame) return null
  const src = preview === 'first' ? shot.firstFrame : shot.keyFrame
  const name = preview === 'first' ? '分镜首帧' : '动作关键帧'
  return (
    <div className="story-images">
      {shot.firstFrame && (
        <button onClick={() => show('first')}>
          <img src={shot.firstFrame} alt="专用首帧" />
          首帧
        </button>
      )}
      {shot.keyFrame && (
        <button onClick={() => show('key')}>
          <img src={shot.keyFrame} alt="动作关键帧" />
          关键帧
        </button>
      )}
      {preview && src && (
        <Modal title={name} close={() => show(undefined)}>
          <div className="stack">
            <img className="pr-large" style={{ maxHeight: '62vh' }} src={src} alt={name + '预览'} />
            <a className="pr-btn" href={src} download={name}>
              下载{name}
            </a>
          </div>
        </Modal>
      )}
    </div>
  )
}
