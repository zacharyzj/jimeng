import { useMemo } from 'react'
import { AudioLines } from 'lucide-react'
import { planAmbience } from './ambience.ts'
import { activeAmbience, type AmbienceTrack } from './shotAmbience.ts'
import type { Episode } from './types.ts'
import { useMediaUrl } from './ui.tsx'

type Props = {
  episode: Episode
  index: number
  disabled: boolean
  progress: string
  make: (batch: boolean) => void
  save: (track?: AmbienceTrack) => void
}

export function AmbiencePanel({ episode, index, disabled, progress, make, save }: Props) {
  const track = episode.shots[index].ambience
  const url = useMediaUrl(track?.audio)
  const plan = useMemo(() => planAmbience(episode, index), [episode, index])
  const stale = track && track.fingerprint !== plan.fingerprint
  const missing = useMemo(() => episode.shots.filter((_, i) => !activeAmbience(episode, i)).length, [episode])
  return (
    <fieldset disabled={disabled}>
      <legend>分镜环境音</legend>
      <small>
        本镜方案 · {plan.labels.join(' · ')} · {plan.seconds} 秒
      </small>
      <div className="snd-row">
        <button className="pr-btn" onClick={() => make(false)}>
          <AudioLines />
          {track ? '重做本镜环境音' : '生成本镜环境音'}
        </button>
        <button className="pr-btn" onClick={() => make(true)} disabled={!missing}>
          补齐本集环境音 · {missing} 镜
        </button>
        {progress && <small role="status">{progress}</small>}
      </div>
      <small>按分镜在本机合成，与对白、配乐独立混音。补齐本集只处理缺少或过期的镜头。</small>
      {track && url && (
        <>
          {stale && <small className="warn">分镜已变化。旧环境音仅供试听，不参与连播和导出。</small>}
          <div className="snd-row">
            <audio
              key={url}
              aria-label="试听环境音"
              src={url}
              controls
              ref={(node) => {
                if (node) node.volume = track.volume
              }}
            />
            <label>
              环境音量 {Math.round(track.volume * 100)}%
              <input
                aria-label="环境音量"
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={track.volume}
                onChange={(e) => save({ ...track, volume: +e.target.value })}
              />
            </label>
            <a className="pr-btn" href={url} download={`镜头${index + 1}-环境音.wav`}>
              下载环境音
            </a>
            <button className="pr-btn" onClick={() => save()}>
              移除环境音
            </button>
          </div>
        </>
      )}
    </fieldset>
  )
}
