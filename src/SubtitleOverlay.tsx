import { useEffect, useRef, type RefObject } from 'react'
import type { Shot } from './types.ts'
import type { Subtitles } from './sound.ts'
import { cueAt, drawSubtitle, subtitleCues } from './subtitles.ts'

type Props = { player: RefObject<HTMLVideoElement | null>; shot: Shot; settings: Subtitles; ratio: string }

export function SubtitleOverlay({ player, shot, settings, ratio }: Props) {
  const overlay = useRef<HTMLCanvasElement>(null)
  const [x, y] = ratio.split(':').map(Number)
  useEffect(() => {
    const v = player.current
    const canvas = overlay.current
    const c = canvas?.getContext('2d')
    if (!v || !canvas || !c) return
    const cues = subtitleCues(shot, settings)
    let last: string | undefined
    let frame = 0
    const draw = () => {
      cancelAnimationFrame(frame)
      const text = cueAt(cues, v.currentTime)
      if (text !== last) {
        last = text
        canvas.setAttribute('aria-label', text)
        c.clearRect(0, 0, canvas.width, canvas.height)
        drawSubtitle(c, text)
      }
      if (!v.paused && !v.ended) frame = requestAnimationFrame(draw)
    }
    // Native video fullscreen hides sibling overlays. Use matching timed text there.
    let track: HTMLTrackElement | undefined
    const fullscreen = () => {
      if (document.fullscreenElement !== v) {
        track?.remove()
        track = undefined
      } else if (!track) {
        track = document.createElement('track')
        track.label = '中文'
        track.srclang = 'zh'
        track.kind = 'subtitles'
        v.appendChild(track)
        for (const cue of cues) track.track.addCue(new VTTCue(cue.start, cue.end, cue.text))
        track.track.mode = 'showing'
      }
    }
    const events = ['loadedmetadata', 'playing', 'pause', 'seeked', 'ended']
    for (const event of events) v.addEventListener(event, draw)
    document.addEventListener('fullscreenchange', fullscreen)
    fullscreen()
    draw()
    return () => {
      cancelAnimationFrame(frame)
      for (const event of events) v.removeEventListener(event, draw)
      document.removeEventListener('fullscreenchange', fullscreen)
      track?.remove()
    }
  }, [player, shot, settings, ratio])
  return (
    <canvas
      className="shot-subtitles"
      ref={overlay}
      width={Math.round((1280 * x) / Math.max(x, y))}
      height={Math.round((1280 * y) / Math.max(x, y))}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        objectFit: 'contain',
      }}
    />
  )
}
