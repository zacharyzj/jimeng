// A lossless APNG maps one image to one step of the native S2V input clock.
// Keep identical frames too. Most animation encoders coalesce holds, which
// shifts the gesture relative to the audio when LoadImage ignores timestamps.
const magic = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const crcTable = Array.from({ length: 256 }, (_, i) => {
  let x = i
  for (let j = 0; j < 8; j++) x = x & 1 ? 0xedb88320 ^ (x >>> 1) : x >>> 1
  return x >>> 0
})
function chunk(tag: string, ...data: Uint8Array[]) {
  const n = data.reduce((sum, b) => sum + b.length, 0)
  const bytes = new Uint8Array(n + 12)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, n)
  bytes.set(new TextEncoder().encode(tag), 4)
  let i = 8
  for (const b of data) {
    bytes.set(b, i)
    i += b.length
  }
  let crc = 0xffffffff
  for (let j = 4; j < i; j++) crc = crcTable[(crc ^ bytes[j]) & 255] ^ (crc >>> 8)
  view.setUint32(i, crc ^ 0xffffffff)
  return bytes
}
function u32(n: number) {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n)
  return b
}
export function frameSequence(pngs: Uint8Array[]) {
  if (pngs.length < 2 || pngs.length > 81) throw Error('参考帧数无效。')
  const parts: BlobPart[] = [magic]
  let seq = 0
  const header = pngs[0].slice(16, 29)
  parts.push(chunk('IHDR', header), chunk('acTL', u32(pngs.length), u32(0)))
  for (const [i, b] of pngs.entries()) {
    if (!magic.every((v, k) => b[k] === v) || !header.every((v, k) => b[16 + k] === v))
      throw Error('序列图片尺寸或色彩模式不同。')
    parts.push(
      chunk(
        'fcTL',
        u32(seq++),
        header.subarray(0, 8),
        new Uint8Array(8),
        new Uint8Array([0, 1, 0, 16, 0, 0]),
      ),
    )
    const view = new DataView(b.buffer, b.byteOffset, b.length)
    let pixels = false
    for (let p = 8; p + 12 <= b.length;) {
      const n = view.getUint32(p)
      if (p + n + 12 > b.length) throw Error('骨骼帧损坏。')
      if (view.getUint32(p + 4) === 0x49444154) {
        const data = b.subarray(p + 8, p + n + 8)
        parts.push(i === 0 ? chunk('IDAT', data) : chunk('fdAT', u32(seq++), data))
        pixels = true
      }
      p += 12 + n
    }
    if (!pixels) throw Error('无法编码动作序列。')
  }
  parts.push(chunk('IEND'))
  const file = new Blob(parts, { type: 'image/png' })
  if (file.size > 12 * 1024 ** 2) throw Error('动作序列过大，请使用黑底骨骼视频。')
  return file
}
export function targetSize(ratio: string) {
  const [w, h] = ratio.split(':').map(Number)
  if (!w || !h || !Number.isFinite(w / h) || w <= 0 || h <= 0) throw Error('画幅无效。')
  const scale = 576 / Math.max(w, h)
  return [Math.max(2, Math.round((w * scale) / 2) * 2), Math.max(2, Math.round((h * scale) / 2) * 2)]
}
export async function encodeCanvas(canvas: HTMLCanvasElement) {
  const frame = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(Error('帧编码失败。'))), 'image/png'),
  )
  return new Uint8Array(await frame.arrayBuffer())
}
export async function sampleVideo(
  file: Blob,
  ratio: string,
  seconds: number,
  tail: boolean,
  signal: AbortSignal,
  tailFrames: 5 | 13 = 13,
) {
  signal.throwIfAborted()
  const el = document.createElement('video')
  el.muted = true
  el.playsInline = true
  el.preload = 'auto'
  const url = URL.createObjectURL(file)
  function wait(event: string, start: () => void) {
    return new Promise<void>((ok, fail) => {
      const timer = setTimeout(bad, 20000)
      function clean() {
        clearTimeout(timer)
        el.removeEventListener(event, done)
        el.removeEventListener('error', bad)
        signal.removeEventListener('abort', bad)
      }
      function done() {
        clean()
        ok()
      }
      function bad() {
        clean()
        fail(signal.aborted ? signal.reason : Error('无法读取视频帧，请使用本机可播放的 MP4 或 WebM。'))
      }
      signal.addEventListener('abort', bad, { once: true })
      el.addEventListener(event, done, { once: true })
      el.addEventListener('error', bad, { once: true })
      try {
        start()
      } catch {
        bad()
      }
    })
  }
  try {
    await wait('loadeddata', () => {
      el.src = url
    })
    if (!Number.isFinite(el.duration) || el.duration < 0.2 || el.duration > 60)
      throw Error('动作视频时长应在 0.2 到 60 秒之间。')
    const [w, h] = targetSize(ratio)
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const g = c.getContext('2d', { alpha: false })!
    const scale = tail
      ? Math.max(w / el.videoWidth, h / el.videoHeight)
      : Math.min(w / el.videoWidth, h / el.videoHeight)
    const W = el.videoWidth * scale,
      H = el.videoHeight * scale
    const count = tail ? Math.min(tailFrames, Math.floor(el.duration * 16)) : seconds * 16 + 1
    const frames: Uint8Array[] = []
    for (let j = 0; j < count; j++) {
      signal.throwIfAborted()
      const t = tail
        ? Math.max(0, el.duration - (count - j - 0.5) / 16)
        : Math.min((j * el.duration) / (count - 1), el.duration - 0.015)
      if (Math.abs(el.currentTime - t) > 0.00001)
        await wait('seeked', () => {
          el.currentTime = t
        })
      g.fillStyle = '#000'
      g.fillRect(0, 0, w, h)
      g.drawImage(el, (w - W) / 2, (h - H) / 2, W, H)
      frames.push(await encodeCanvas(c))
    }
    return frameSequence(frames)
  } finally {
    el.removeAttribute('src')
    el.load()
    URL.revokeObjectURL(url)
  }
}
