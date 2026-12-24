import { shotTimeline } from './shotTimeline.ts'
import { snapshot } from './localTake.ts'
import { playable } from './sound.ts'
import { wanLabel, h3Model } from './media.ts'
import type { Shot } from './types.ts'

const labels = { approved: '通过', pending: '复核中', rejected: '未通过', uncertain: '未判定' }
const kinds = { snap: '断裂', creak: '绷紧', impact: '撞击', gallop: '奔跑', turn: '转向', wake: '惊醒' }
function get(file: Blob, name: string) {
  const el = document.createElement('a')
  el.href = URL.createObjectURL(file)
  el.download = name
  el.click()
  setTimeout(() => URL.revokeObjectURL(el.href), 60000)
}

export function TakeDetails({
  shot,
  locked,
  save,
}: {
  shot: Shot
  locked: boolean
  save: (s: Shot) => void
}) {
  const run = shot.renderRun
  const timeline = shotTimeline(shot)
  if (!shot.video && !shot.alternative && !timeline.actions.length && !timeline.speech.length) return null
  return (
    <details className="retake-prompt">
      <summary>
        表演时间表与版本{shot.takeState && ' · ' + labels[shot.takeState]}
        {shot.alternative?.video && ' · 有候选'}
      </summary>
      {timeline.speech.map((line, i) => (
        <p key={i}>
          {line.name}
          {line.offscreen ? ' · 画外' : ''}　{line.start.toFixed(2)}–{line.end.toFixed(2)} 秒　{line.text}
          {line.words?.map((w, j) => (
            <small key={j}>
              {' '}
              {w.text} {w.start.toFixed(2)}s
            </small>
          ))}
        </p>
      ))}
      {timeline.actions.map((a, i) => (
        <p key={i}>
          {a.start.toFixed(2)} 秒 · {kinds[a.kind]} · {a.source === 'observed' ? '导演观察' : '分镜计划'}
        </p>
      ))}
      {shot.video && shot.videoSource === 'comfyui' && !run && <small>旧片缺少种子，无法精确复跑。</small>}
      {(
        [
          ['当前', shot],
          ['候选', shot.alternative],
          ['上次通过', shot.lastApproved],
        ] as const
      ).map(([name, v]) => {
        if (!v?.video || (name === '上次通过' && v.renderRun?.id === shot.alternative?.renderRun?.id))
          return null
        const r = v.renderRun
        const post = playable(v as Shot)
        return (
          <div key={name}>
            <p>
              {name} {v.takeState && labels[v.takeState]}{' '}
              {r &&
                wanLabel(r.model) +
                  (r.model === h3Model.id ? (r.h3Audio ? ' · 配音引导' : ' · 仅图文') : '') +
                  (r.h3Continued ? ' · 接前镜尾帧' : '') +
                  ' · 种子 ' +
                  r.seed +
                  (r.motionFrames ? ' · 接续 ' + r.motionFrames + ' 帧' : '')}
            </p>
            {v.timing?.mismatch && <small>口型检查 · {v.timing.mismatch.detail}</small>}
            {r?.reason && <small>{r.reason}</small>}
            {v.quality?.review?.summary && <small>{v.quality.review.summary}</small>}
            <button className="pr-btn" onClick={() => get(v.video!, name + '-原片.mp4')}>
              保存原片
            </button>
            {post && post !== v.video && (
              <button className="pr-btn" onClick={() => get(post, name + '-后期.mp4')}>
                保存后期
              </button>
            )}
            {r && (
              <button
                className="pr-btn"
                onClick={() =>
                  get(
                    new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' }),
                    'ComfyUI-' + r.id + '.json',
                  )
                }
              >
                保存参数
              </button>
            )}
            {name !== '当前' && v.takeState === 'approved' && (
              <button
                className="pr-btn"
                disabled={locked || !!shot.pendingRun}
                onClick={() =>
                  save({
                    ...shot,
                    ...v,
                    alternative: snapshot(shot),
                    lastApproved: shot.takeState === 'approved' ? snapshot(shot) : undefined,
                  })
                }
              >
                恢复通过版
              </button>
            )}
          </div>
        )
      })}
      {shot.takeHistory
        ?.slice(-5)
        .reverse()
        .map((h) => (
          <small key={h.id}>
            {new Date(h.created).toLocaleString()} · {h.state && labels[h.state]} · {h.seed} {h.reason}
          </small>
        ))}
    </details>
  )
}
