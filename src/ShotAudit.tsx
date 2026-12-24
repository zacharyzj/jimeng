import { useEffect, useState } from 'react'
import { categories, localReview, soundEvidence, type Audit } from './directorReview.ts'
import { labels } from './project.ts'
import type { Episode } from './types.ts'
import type { TimingReport, TimingScore } from './sound.ts'
import { deliveries } from './performance.ts'

export function TimingLines({ report }: { report: TimingReport }) {
  const time = (s: TimingScore) =>
    s.best < 0.4
      ? '节奏相关性低'
      : !s.lagMs
        ? '未测出明显偏移'
        : (s.lagMs < 0 ? '嘴早约 ' : '嘴晚约 ') + Math.abs(s.lagMs) + ' ms'
  return (
    <>
      <strong>
        口型节奏 ·{' '}
        {
          {
            waiting: '等待配音',
            skipped: '跳过',
            aligned: '已检查',
            corrected: '已校准',
            rejected: '保留原画',
            uncertain: '证据不足',
          }[report.state]
        }
      </strong>
      <small className={['rejected', 'uncertain'].includes(report.state) ? 'warn' : ''}>
        {report.detail}
      </small>
      {report.segments?.map(({ start, end, before, after }, j) => (
        <small key={j}>
          {start.toFixed(2)}–{end.toFixed(2)} 秒 · {before.frames} 帧 · {time(before)}
          {after && ' → ' + time(after)}
          {report.state === 'rejected' && after && '（未采用）'}
        </small>
      ))}
      {report.audit && <AuditLines title="导演检查" audit={report.audit} />}
    </>
  )
}

export function AuditLines({ audit, title }: { audit: Audit; title: string }) {
  return (
    <>
      <strong>
        {title} · {audit.provider === 'demo' ? '本机预检' : labels[audit.provider]}
      </strong>
      {audit.limitation && <small className="warn">{audit.limitation}</small>}
      <dl>
        {(Object.keys(categories) as (keyof typeof categories)[]).map((k) => (
          <div key={k}>
            <dt>{categories[k]}</dt>
            <dd>{audit.findings[k]}</dd>
          </div>
        ))}
      </dl>
      {audit.issues.map((text, i) => (
        <small className="warn" key={i}>
          {text}
        </small>
      ))}
    </>
  )
}

function TrackCheck({ episode, index }: { episode: Episode; index: number }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof soundEvidence>>>()
  useEffect(() => {
    let ignore = false
    setData(undefined)
    soundEvidence(episode, index)
      .then((v) => {
        if (!ignore) setData(v)
      })
      .catch(() => {})
    return () => {
      ignore = true
    }
  }, [episode, index])
  if (!data) return <small>正在检测音轨…</small>
  return (
    <>
      <strong>当前音轨 · 混音前估算</strong>
      <small>
        {[
          ['配音', data.speech],
          ['环境音', data.bg],
          ['配乐', data.bgm],
        ]
          .map(([name, value]) => name + ' ' + (typeof value === 'object' ? value.rmsDb + ' dBFS' : '未测得'))
          .join('　')}
      </small>
      {data.speech?.active && (
        <small>
          配音有效段约 {data.speech.active.start.toFixed(2)} 至 {data.speech.active.end.toFixed(2)} 秒 ·
          按音量估计
        </small>
      )}
      {data.ambience && <small>{data.ambience.join(' · ')}</small>}
      {data.issues.map((issue, i) => (
        <small className="warn" key={i}>
          {issue}
        </small>
      ))}
    </>
  )
}

export function ShotAudit({ episode, index }: { episode: Episode; index: number }) {
  const [open, toggle] = useState(false)
  const shot = episode.shots[index]
  const review = shot.audit ?? localReview(episode, index)
  const post = shot.lipSync?.audit
  const visual = shot.quality?.review
  const issues =
    review.issues.length +
    (post?.issues.length || 0) +
    (visual?.issues.length || 0) +
    (shot.quality?.warnings.length || 0) +
    (shot.timing?.audit?.issues.length ?? 0) +
    Number(shot.timing?.state === 'rejected' || shot.timing?.state === 'uncertain')
  return (
    <details className="shot-audit" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        导演审查　<small>{issues ? issues + ' 项提醒' : '分镜 · 画面 · 声音'}</small>
      </summary>
      {open && (
        <div>
          <AuditLines audit={review} title="分镜审查" />
          {review.delivery && <small>导演建议语气 · {deliveries[review.delivery]}</small>}
          {shot.videoOutdated && <small className="warn">分镜已修改。下方影像与口型记录对应旧版本。</small>}
          <strong>视频画面</strong>
          {visual ? (
            <>
              <small>{visual.summary}</small>
              {visual.issues.map((i, n) => (
                <small key={n} className="warn">
                  {i}
                </small>
              ))}
              {visual.suggestion && <small>{visual.suggestion}</small>}
            </>
          ) : (
            <small>{shot.video ? '未取得导演看图报告。' : '尚未生成视频，表情和动作待核验。'}</small>
          )}
          {shot.quality?.warnings.map((w, i) => (
            <small className="warn" key={i}>
              {w}
            </small>
          ))}
          {shot.timing ? (
            <TimingLines report={shot.timing} />
          ) : post ? (
            <AuditLines audit={post} title="口型生成时的复核" />
          ) : (
            <small>
              {shot.lipSync
                ? '已生成口型，未取得复核结果。'
                : shot.dubbing?.narration
                  ? '画外配音无需口型。'
                  : '未做口型同步。'}
            </small>
          )}
          <TrackCheck episode={episode} index={index} />
          <small>抽帧与电平不能验证逐音素同步、实际发音和听感。</small>
        </div>
      )}
    </details>
  )
}
