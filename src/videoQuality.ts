import type { Shot } from './types.ts'

export type QualityReport = {
  width: number
  height: number
  duration: number
  samples: number
  warnings: string[]
  faceSamples?: number
  limitation?: string
}

type Face = { x: number; y: number; width: number; height: number }
type Detector = { detect(input: HTMLCanvasElement): Promise<{ boundingBox: Face }[]> }
type Frame = { time: number; gray: Uint8Array; dark: boolean; face?: Face & { detail: number } }
const count = 12
const size = 80

function canvas(width: number, height: number) {
  const element = document.createElement('canvas')
  element.width = width
  element.height = height
  const context = element.getContext('2d', { willReadFrequently: true })
  if (!context) throw Error()
  return context
}

// Register before assigning src/currentTime, and discard listeners even on a broken decoder.
function decode(
  player: HTMLVideoElement,
  event: 'loadedmetadata' | 'seeked',
  signal: AbortSignal,
  start: () => void,
) {
  signal.throwIfAborted()
  if (player.error) throw Error()
  return new Promise<void>((resolve, reject) => {
    function finish() {
      player.removeEventListener(event, ready)
      player.removeEventListener('error', fail)
      signal.removeEventListener('abort', fail)
    }
    function fail() {
      finish()
      reject(Error())
    }
    function ready() {
      finish()
      resolve()
    }
    player.addEventListener(event, ready)
    player.addEventListener('error', fail)
    signal.addEventListener('abort', fail)
    try {
      start()
    } catch {
      fail()
    }
  })
}

function luma(ctx: CanvasRenderingContext2D) {
  const { data } = ctx.getImageData(0, 0, size, size)
  const gray = new Uint8Array(size * size)
  for (let i = 0, j = 0; i < gray.length; i++, j += 4)
    gray[i] = (54 * data[j] + 183 * data[j + 1] + 19 * data[j + 2]) >> 8
  return gray
}

// Optional browser feature. Stop trying on the first failure or slow detection.
function detector() {
  try {
    const FaceDetector = (
      globalThis as unknown as {
        FaceDetector?: new (options: { fastMode: boolean; maxDetectedFaces: number }) => Detector
      }
    ).FaceDetector
    return FaceDetector && new FaceDetector({ fastMode: true, maxDetectedFaces: 2 })
  } catch {
    return undefined
  }
}

async function faceDetail(
  model: Detector,
  image: HTMLCanvasElement,
  grid: CanvasRenderingContext2D,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const faces = await new Promise<{ boundingBox: Face }[]>((resolve, reject) => {
    function finish() {
      clearTimeout(clock)
      signal.removeEventListener('abort', fail)
    }
    function fail() {
      finish()
      reject(Error())
    }
    const clock = setTimeout(fail, 300)
    signal.addEventListener('abort', fail)
    Promise.resolve()
      .then(() => model.detect(image))
      .then((result) => {
        finish()
        resolve(result)
      }, fail)
  })
  if (faces.length !== 1) return
  const { x, y, width, height } = faces[0].boundingBox
  if (Math.min(width, height) < 48 || x < 0 || y < 0 || x + width > image.width || y + height > image.height)
    return
  grid.drawImage(image, x, y, width, height, 0, 0, size, size)
  const gray = luma(grid)
  let detail = 0
  // Compare high-frequency detail at a consistent face scale, excluding the box border.
  for (let row = 10; row < size - 10; row++) {
    for (let col = 10; col < size - 10; col++) {
      const i = row * size + col
      detail += Math.abs(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - size] - gray[i + size])
    }
  }
  return { x, y, width, height, detail: detail / (size - 20) ** 2 }
}

// A common translation must explain both the centre and the lower image. Neither region
// is an anatomical landmark. Panning and tracking can produce the same measurements.
function shift(a: Uint8Array, b: Uint8Array) {
  function error(offset: number, top: number, bottom: number) {
    let sum = 0
    for (let y = top; y < bottom; y += 2) {
      for (let i = y * size + 12; i < y * size + size - 12; i += 2) sum += Math.abs(a[i] - b[i + offset])
    }
    return sum
  }
  const still = error(0, 12, 54)
  if (still < 2800) return 0
  let best = still,
    dx = 0,
    dy = 0
  for (let y = -6; y <= 6; y++) {
    for (let x = -9; x <= 9; x++) {
      const diff = error(y * size + x, 12, 54)
      if (diff < best) {
        best = diff
        dx = x
        dy = y
      }
    }
  }
  const low = error(0, 54, 72)
  if (best > still * 0.32 || low < 1200 || error(dy * size + dx, 54, 72) > low * 0.35) return 0
  return Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : 2 * Math.sign(dy)
}

function review(frames: Frame[], shot: Shot, warnings: string[]) {
  const black = frames.filter((f) => f.dark)
  if (black.length)
    warnings.push(
      black[0].time.toFixed(1) +
        ' 秒附近疑似黑屏，共 ' +
        black.length +
        ' 帧接近全黑，请核对暗场和淡入淡出。',
    )
  // Avoid treating e.g. “走廊中逐步推近” as a request for visible footsteps.
  const steps =
    /走(?!廊|道|光|神)|[脚散踏快慢大跨]步|步[行伐入履]|奔|跑|跳跃|迈|追赶|疾行|行进|前行|行来|抬轿|\b(?:walk|run|strid|march|gait)/i.test(
      (shot.videoPrompt?.trim() || shot.description + ' ' + shot.camera) +
        ' ' +
        (shot.direction?.motion || ''),
    )
  const shifts: number[] = []
  const changes: number[] = []
  let still = 0,
    longest = 0,
    end = 0
  let blur = 0,
    shape = 0
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1],
      b = frames[i]
    let sum = 0,
      changed = 0
    for (let j = 0; j < a.gray.length; j++) {
      const diff = Math.abs(a.gray[j] - b.gray[j])
      sum += diff
      if (diff > 8) changed++
    }
    const average = sum / a.gray.length
    // A fade to black is reported separately. It should not hide a later jump cut.
    changes.push(a.dark || b.dark ? 0 : average)
    still = !a.dark && !b.dark && average < 1 && changed < a.gray.length * 0.005 ? still + 1 : 0
    if (still > longest) {
      longest = still
      end = i
    }
    if (steps && average > 4) shifts.push(shift(a.gray, b.gray))
    const p = a.face,
      q = b.face
    if (!p || !q || average > 48) continue
    if (
      Math.abs(p.x + p.width / 2 - q.x - q.width / 2) > p.width * 0.45 ||
      Math.abs(p.y + p.height / 2 - q.y - q.height / 2) > p.height * 0.45
    )
      continue
    const ratio = (p.width * q.height) / (q.width * p.height)
    if (ratio > 1.5 || ratio < 1 / 1.5) shape = b.time
    if (
      Math.max(p.detail, q.detail) > 6 &&
      Math.min(p.detail, q.detail) < Math.max(p.detail, q.detail) * 0.25
    )
      blur = p.detail < q.detail ? a.time : b.time
  }
  if (longest >= 3 && frames[end].time - frames[end - longest].time >= 0.7)
    warnings.push(
      frames[end - longest].time.toFixed(1) +
        ' 至 ' +
        frames[end].time.toFixed(1) +
        ' 秒抽帧几乎相同，可能画面停滞或有意定格。',
    )
  const peak = Math.max(...changes)
  const median = [...changes].sort((a, b) => a - b)[Math.floor(changes.length / 2)]
  if (peak > Math.max(48, median * 3))
    warnings.push(
      frames[changes.indexOf(peak) + 1].time.toFixed(1) + ' 秒附近画面突变，请检查跳帧、闪烁或转场。',
    )
  if (shifts.some((d) => d && shifts.filter((x) => x === d).length >= 4))
    warnings.push('多组抽帧中画面中部与下方疑似整体平移，可能是运镜，请回看脚步是否打滑。')
  // Check a sustained highlight surge, rather than a single light or flash.
  // This is a whole-frame measurement and cannot locate facial landmarks.
  const highlights = frames.map((f) => f.gray.filter((y) => y >= 245).length / f.gray.length)
  const baseline = Math.max(...highlights.slice(0, 3))
  const surge = highlights.findIndex(
    (v, i) => i >= 3 && Math.min(v, highlights[i + 1] ?? 0) > Math.max(baseline * 3, baseline + 0.006),
  )
  if (surge >= 0 && !black.length)
    warnings.push(frames[surge].time.toFixed(1) + ' 秒后极亮区域明显增多，请核对高光、肤色和光源变化。')
  if (blur) warnings.push(blur.toFixed(1) + ' 秒附近人脸区域细节锐减，可能失焦或运动模糊。')
  if (shape)
    warnings.push(shape.toFixed(1) + ' 秒附近人脸检测框比例突变，请复核是否形变，也可能是转头或检测偏差。')
}

export async function inspectVideo(
  video: Blob,
  shot: Shot,
  signal: AbortSignal,
): Promise<{ report: QualityReport; sheet?: string }> {
  signal.throwIfAborted()
  const report: QualityReport = {
    width: 0,
    height: 0,
    duration: 0,
    samples: 0,
    warnings: [],
    faceSamples: 0,
    limitation: '只检查抽样画面，无法确认人物身份一致、面部或腿脚动作自然，也可能漏掉帧间问题。',
  }
  const warn = (text: string) => {
    report.warnings.push(text)
    return { report }
  }
  if (!video.size) return warn('视频文件为空，无法检查。')
  if (typeof document === 'undefined') return warn('当前环境无法解码视频，请手动检查原片。')
  const timer = new AbortController()
  const clock = setTimeout(() => timer.abort(), 12_000)
  const stop = timer.signal
  const cancel = () => timer.abort()
  signal.addEventListener('abort', cancel, { once: true })
  let player: HTMLVideoElement | undefined
  let url: string | undefined
  try {
    const media = document.createElement('video')
    player = media
    media.muted = true
    media.preload = 'auto'
    const source = URL.createObjectURL(video)
    url = source
    await decode(media, 'loadedmetadata', stop, () => {
      media.src = source
    })
    stop.throwIfAborted()
    const { videoWidth: w, videoHeight: h, duration } = media
    report.width = w
    report.height = h
    if (!w || !h) return warn('没有可解码的视频画面，请检查文件和编码。')
    if (!Number.isFinite(duration) || duration <= 0) return warn('无法读取有效视频时长，未完成抽帧。')
    report.duration = duration
    if (Math.min(w, h) < 360) warn('画面短边不足 360 像素，请检查导出清晰度。')
    if (Math.abs(duration - shot.seconds) > 0.35)
      warn('视频时长 ' + duration.toFixed(2) + ' 秒，与分镜设定的 ' + shot.seconds + ' 秒不符。')
    const scale = Math.min(1, 480 / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale))
    const columns = h > w ? 4 : 3
    const sheet = canvas(width * columns, (height + 20) * (count / columns))
    sheet.fillRect(0, 0, sheet.canvas.width, sheet.canvas.height)
    sheet.fillStyle = 'white'
    sheet.font = '14px sans-serif'
    const frame = canvas(width, height)
    const grid = canvas(size, size)
    const frames: Frame[] = []
    let model = detector()
    const inset = Math.min(0.05, duration / (count * 2))
    for (let i = 0; i < count; i++) {
      const time = inset + ((duration - 2 * inset) * i) / (count - 1)
      await decode(media, 'seeked', stop, () => {
        media.currentTime = time
      })
      stop.throwIfAborted()
      if (media.error || media.readyState < 2) throw Error()
      frame.drawImage(media, 0, 0, width, height)
      grid.drawImage(frame.canvas, 0, 0, size, size)
      const gray = luma(grid)
      const dark = gray.filter((v) => v < 12).length >= gray.length * 0.99
      const sample: Frame = { time, gray, dark }
      if (model && !dark) {
        try {
          sample.face = await faceDetail(model, frame.canvas, grid, stop)
        } catch {
          stop.throwIfAborted()
          model = undefined
        }
      }
      frames.push(sample)
      report.samples = frames.length
      if (sample.face) report.faceSamples = (report.faceSamples ?? 0) + 1
      const x = (i % columns) * width,
        y = Math.floor(i / columns) * (height + 20)
      sheet.drawImage(frame.canvas, x, y)
      sheet.fillText(time.toFixed(2) + ' s', x + 5, y + height + 15)
    }
    review(frames, shot, report.warnings)
    stop.throwIfAborted()
    const jpeg = sheet.canvas.toDataURL('image/jpeg', 0.84)
    if (!jpeg.startsWith('data:image/jpeg;base64,')) return warn('未能生成抽帧联图。')
    return { report, sheet: jpeg }
  } catch {
    signal.throwIfAborted()
    return warn(
      timer.signal.aborted
        ? '本机视频检查超时，未完成抽帧，请手动复核。'
        : '视频解码或抽帧失败，可能文件损坏或当前环境不支持该编码。',
    )
  } finally {
    clearTimeout(clock)
    signal.removeEventListener('abort', cancel)
    if (url) URL.revokeObjectURL(url)
    player?.removeAttribute?.('src')
    player?.load?.()
  }
}
