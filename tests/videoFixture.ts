import { createCanvas } from '@napi-rs/canvas'
import { ArrayBufferTarget, Muxer } from 'webm-muxer'

// Mux real VP8 keyframes so the local checker can seek to each sample. The
// deliberately small frames also trigger a predictable local quality warning.
export function testVideo() {
  const width = 96
  const height = 64
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  const target = new ArrayBufferTarget()
  const muxer = new Muxer({ target, video: { codec: 'V_VP8', width, height, frameRate: 4 } })
  const frames: string[] = []
  for (let i = 0; i <= 12; i++) {
    ctx.fillStyle = '#166378'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#ffe672'
    ctx.fillRect(8 + i * 5, 20, 16, 24)
    if (i < 4) frames.push(canvas.toDataURL('image/png'))
    const webp = canvas.toBuffer('image/webp', 90)
    const offset = webp.indexOf('VP8 ')
    if (offset < 0) throw Error('测试图缺少 VP8 数据')
    const length = webp.readUInt32LE(offset + 4)
    muxer.addVideoChunkRaw(webp.subarray(offset + 8, offset + 8 + length), 'key', i * 250_000)
  }
  muxer.finalize()
  return {
    frame: frames[0],
    frames,
    video: 'data:video/webm;base64,' + Buffer.from(target.buffer).toString('base64'),
  }
}
