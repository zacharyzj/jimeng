import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { lipDraft, lipSettings, lipSummary, locateMouth, mouthWidthLimit, type Mouth } from './sound.ts'

type Props = {
  source: string
  mouth?: Mouth
  setMouth: (value: Mouth | undefined) => void
}

export function MouthPicker({ source, mouth, setMouth }: Props) {
  const [ready, setReady] = useState(false)
  const [error, fail] = useState('')
  const video = useRef<HTMLVideoElement>(null)
  const zoom = useRef<HTMLCanvasElement>(null)
  // Three mouth widths across the detail view, independent of source resolution.
  const crop = (mouth?.width ?? 0) * 3
  useLayoutEffect(() => {
    const v = video.current
    const ctx = zoom.current?.getContext('2d')
    if (!ctx || !v || !mouth || !ready) return
    const w = v.videoWidth * crop
    ctx.clearRect(0, 0, 600, 300)
    ctx.drawImage(
      v,
      v.videoWidth * mouth.x - w / 2,
      v.videoHeight * mouth.y - w / 4,
      w,
      w / 2,
      0,
      0,
      600,
      300,
    )
  }, [ready, mouth, crop])
  function select(x: number, y: number) {
    const picked = locateMouth(x, y, mouth?.width)
    setMouth(picked)
    fail(picked ? '' : '太靠近画面边缘，请重新点选双唇中心。')
  }
  function arrow(e: KeyboardEvent) {
    const v = video.current
    if (!v || !mouth || !e.key.startsWith('Arrow')) return
    e.preventDefault()
    const step = e.shiftKey ? 5 : 1
    const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0
    const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0
    select(mouth.x + dx / v.videoWidth, mouth.y + dy / v.videoHeight)
  }

  return (
    <>
      <small>点选首帧中的双唇中心，对准两侧嘴角调整宽度。点击放大图或按方向键可微调中心。</small>
      <div className="snd-locator">
        <button
          type="button"
          className="snd-mouth"
          aria-label="在首帧点选说话人嘴部"
          disabled={!ready}
          onClick={(e) => {
            if (!e.detail) return select(mouth?.x ?? 0.5, mouth?.y ?? 0.5)
            const box = e.currentTarget.getBoundingClientRect()
            select((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height)
          }}
          onKeyDown={arrow}
        >
          <video
            ref={video}
            muted
            playsInline
            preload="auto"
            src={source}
            onLoadedData={() => setReady(true)}
            onError={() => {
              setReady(false)
              setMouth(undefined)
              fail('无法读取原片首帧。')
            }}
          />
          {mouth && (
            <span
              style={{ left: mouth.x * 100 + '%', top: mouth.y * 100 + '%', width: mouth.width * 100 + '%' }}
            />
          )}
        </button>
        {mouth && (
          <div className="snd-focus">
            <button
              type="button"
              className="snd-detail"
              aria-label="放大嘴部并微调中心"
              onKeyDown={arrow}
              onClick={(e) => {
                const v = video.current
                if (!v || !e.detail) return
                const box = e.currentTarget.getBoundingClientRect()
                const scale = crop / box.width
                select(
                  mouth.x + (e.clientX - box.left - box.width / 2) * scale,
                  mouth.y + ((e.clientY - box.top - box.height / 2) * scale * v.videoWidth) / v.videoHeight,
                )
              }}
            >
              <canvas ref={zoom} width={600} height={300} />
            </button>
            <div className="snd-row">
              <label>
                嘴宽 {(mouth.width * 100).toFixed(1)}%
                <input
                  type="range"
                  aria-label="嘴部宽度"
                  min="0.01"
                  max={mouthWidthLimit(mouth.x)}
                  step="0.001"
                  value={mouth.width}
                  onChange={(e) => setMouth({ ...mouth, width: +e.target.value })}
                />
              </label>
            </div>
            <button type="button" className="pr-btn" onClick={() => setMouth(undefined)}>
              重新定位
            </button>
          </div>
        )}
      </div>
      {error && (
        <small role="alert" className="warn">
          {error}
        </small>
      )}
    </>
  )
}

type TimingProps = {
  draft: ReturnType<typeof lipDraft>
  setDraft: (value: ReturnType<typeof lipDraft>) => void
  seconds: number
  timing: ReturnType<typeof lipSettings>
}

export function LipCalibration({ draft, setDraft, seconds, timing }: TimingProps) {
  const { value, error } = timing
  return (
    <details className="snd-calibration">
      <summary>
        校准时间 <small className={error ? 'warn' : ''}>{error ? '请检查时间设置' : lipSummary(value)}</small>
      </summary>
      <div>
        <small>
          只处理本角色在画面内说话的时段。起止时间从本镜开头算起，均留空时处理全镜。静音和选定时段外的画面保留原样。
        </small>
        <div className="snd-row">
          {(['start', 'end'] as const).map((key) => {
            const label = key === 'start' ? '开始' : '结束'
            return (
              <label key={key}>
                {label}（秒）
                <input
                  aria-label={'口型' + label + '时间'}
                  type="number"
                  placeholder={key === 'start' ? '0' : String(+seconds.toFixed(3))}
                  min="0"
                  max={seconds}
                  step="0.01"
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                />
              </label>
            )
          })}
          <label>
            偏移（毫秒）
            <input
              aria-label="口型偏移"
              type="number"
              min="-300"
              max="300"
              step="1"
              placeholder="0"
              value={draft.offsetMs}
              onChange={(e) => setDraft({ ...draft, offsetMs: e.target.value })}
            />
          </label>
          <button type="button" className="pr-btn" onClick={() => setDraft(lipDraft({ model: draft.model }))}>
            重置时间
          </button>
        </div>
        <small>嘴动得太早时填正数，让口型延后。太晚时填负数。范围 ±300 毫秒，配音时间不变。</small>
        {error && (
          <small role="alert" className="warn">
            {error}
          </small>
        )}
      </div>
    </details>
  )
}

// The result is the playback clock. Only use a separate track if the voice
// changed after rendering, when the embedded take is no longer current.
export function LipPreview({
  source,
  result,
  enhanced,
  speech,
  calibrated,
}: {
  source: string
  result: string
  enhanced: boolean
  speech?: string
  calibrated?: boolean
}) {
  const [compare, setCompare] = useState(false)
  const original = useRef<HTMLVideoElement>(null)
  const output = useRef<HTMLVideoElement>(null)
  const dub = useRef<HTMLAudioElement>(null)
  const label = calibrated ? '自动校准结果' : '口型同步结果'
  const before = calibrated ? '校准前' : enhanced ? '增强底片' : '原片'
  function follow() {
    const video = output.current
    if (!video) return
    for (const src of [original.current, dub.current]) {
      if (!src || !src.readyState) continue
      if (src === dub.current) {
        video.muted = true
        src.volume = video.volume
      }
      if (video.currentTime >= src.duration) {
        src.pause()
        continue
      }
      if (Math.abs(src.currentTime - video.currentTime) > 0.035 || video.paused || video.seeking)
        src.currentTime = video.currentTime
      src.playbackRate = video.playbackRate
      if (video.paused || video.seeking || video.readyState < 3) src.pause()
      else if (src.paused) void src.play().catch(() => {})
    }
  }
  return (
    <>
      <div className="snd-row">
        <label>
          <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
          同屏对比{before}
        </label>
        <small>播放同步结果可听到本镜配音。</small>
      </div>
      <div className="snd-lip-compare">
        {compare && (
          <div>
            <small>{before} · 静音</small>
            <video
              className="snd-preview"
              aria-label={calibrated ? '校准前画面' : '口型原片'}
              ref={original}
              src={source}
              playsInline
              muted
              onLoadedData={follow}
            />
          </div>
        )}
        <div>
          <small>{label}</small>
          {speech && <audio ref={dub} src={speech} preload="auto" onLoadedData={follow} />}
          <video
            className="snd-preview"
            aria-label={label}
            ref={output}
            src={result}
            muted={!!speech}
            playsInline
            controls
            onPlaying={follow}
            onPause={follow}
            onTimeUpdate={follow}
            onSeeking={follow}
            onSeeked={follow}
            onWaiting={follow}
            onRateChange={follow}
            onVolumeChange={follow}
            onEnded={follow}
          />
        </div>
      </div>
    </>
  )
}
