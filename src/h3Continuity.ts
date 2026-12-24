import type { Shot } from './types.ts'
import { usableTake } from './wanSound.ts'

const reset =
  /梦境|跳切|切至|转场|多年后|flashback|换机位|换景|切到|切回|反打|反拍|闪回|另一个角度|时间跳跃|次日|jump cut|cut to|new angle|reverse shot/i
const continued =
  /接上镜|承接|紧接|延续|同机位|继续|仍然|沿用|保持原|continuous|continues?|same (?:angle|shot)|keeps? (?:moving|running)/i

export function h3CanContinue(shot: Shot, previous?: Shot): previous is Shot & { video: Blob } {
  if (!previous?.video?.size || previous.pendingRun || previous.framesOutdated || shot.pendingRun)
    return false
  if (shot.firstFrame && !shot.storyFirst && !shot.autoFrameKey) return false
  // Never take a superseded version or let a forced Wan setting bypass the scene checks.
  if (!shot.scene.trim() || shot.scene.trim() !== previous.scene.trim() || !usableTake(previous, true))
    return false
  if (
    shot.characters.length !== previous.characters.length ||
    !shot.characters.every((c, i) => c === previous.characters[i])
  )
    return false
  const camera = shot.camera.trim()
  const action = [shot.description, shot.videoPrompt, camera].join(' ')
  if (!camera || !previous.camera.trim() || reset.test(action)) return false
  if (camera !== previous.camera.trim() && !/^(同机位|沿用上镜机位|same angle)$/i.test(camera)) return false
  return continued.test(action) || (!!shot.description.trim() && shot.description === previous.description)
}

// Compare neighboring tail samples before taking a full-size PNG. A flash,
// a blank frame or a sudden loss of texture should not seed the next shot.
const side = 96
function sample(ctx: CanvasRenderingContext2D, player: HTMLVideoElement) {
  ctx.drawImage(player, 0, 0, side, side)
  const { data } = ctx.getImageData(0, 0, side, side)
  const gray = new Uint8Array(side * side)
  let detail = 0,
    sum = 0
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    const v = (54 * data[j] + 183 * data[j + 1] + 19 * data[j + 2]) >> 8
    gray[i] = v
    sum += v
    if (i >= side) detail += Math.abs(v - gray[i - side])
    if (i % side) detail += Math.abs(v - gray[i - 1])
  }
  const mean = sum / gray.length
  if (mean > 10 && mean < 246 && detail > gray.length * 2) return { gray, detail }
}

export async function h3ContinueFrame(
  shot: Shot,
  previous: Shot | undefined,
  signal: AbortSignal,
): Promise<Blob | undefined> {
  signal.throwIfAborted()
  if (!h3CanContinue(shot, previous) || typeof document === 'undefined') return
  const player = document.createElement('video')
  const url = URL.createObjectURL(previous.video)
  const stop = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  async function wait(event: 'loadedmetadata' | 'seeked', begin: () => void) {
    stop.throwIfAborted()
    const listeners = new AbortController()
    const options = { signal: listeners.signal }
    try {
      await new Promise<void>((resolve, reject) => {
        player.addEventListener(event, () => resolve(), options)
        player.addEventListener('error', reject, options)
        stop.addEventListener('abort', reject, options)
        begin()
      })
      stop.throwIfAborted()
    } finally {
      listeners.abort()
    }
  }
  try {
    player.muted = true
    player.preload = 'auto'
    await wait('loadedmetadata', () => {
      player.src = url
    })
    const { videoWidth: w, videoHeight: h, duration } = player
    if (!w || !h || !Number.isFinite(duration) || duration < 0.2) return
    const grid = document.createElement('canvas')
    grid.width = grid.height = side
    const ctx = grid.getContext('2d', { willReadFrequently: true })!
    const output = document.createElement('canvas')
    const scale = Math.min(1, 1280 / Math.max(w, h))
    output.width = Math.round(w * scale)
    output.height = Math.round(h * scale)
    let last: ReturnType<typeof sample>,
      found = false
    for (const offset of [2.5, 1.5, 0.5]) {
      await wait('seeked', () => {
        player.currentTime = duration - offset / 24
      })
      const current = sample(ctx, player)
      if (current && last && current.detail > last.detail * 0.5) {
        const before = last.gray
        const delta = current.gray.reduce((sum, v, i) => sum + Math.abs(v - before[i]), 0)
        if (delta / before.length < 38) {
          output.getContext('2d')!.drawImage(player, 0, 0, output.width, output.height)
          found = true
        }
      }
      last = current
    }
    if (!found) return
    const frame = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, 'image/png'))
    stop.throwIfAborted()
    return frame ?? undefined
  } catch {
    signal.throwIfAborted()
  } finally {
    player.removeAttribute('src')
    player.load()
    URL.revokeObjectURL(url)
  }
}
