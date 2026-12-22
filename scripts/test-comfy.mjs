import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { comfySmoke, comfyStatus } from '../server/comfy.ts'
import { comfyVideoTimeout } from '../src/timeouts.ts'
import { createCanvas } from '@napi-rs/canvas'

const dir = fileURLToPath(new URL('../.local/', import.meta.url))
await mkdir(dir, { recursive: true })
const state = await comfyStatus()
console.log(state.detail)
if (!state.ready) throw Error('请先启动本机 ComfyUI 并检查模型文件。')
const canvas = createCanvas(256, 160)
const c = canvas.getContext('2d')
c.fillStyle = '#fcfaf4'
c.fillRect(0, 0, 256, 160)
c.beginPath()
c.arc(80, 90, 36, 0, 2 * Math.PI)
c.fillStyle = '#2475db'
c.fill()
const result = await comfySmoke(AbortSignal.timeout(comfyVideoTimeout * 60_000), {
  mime_type: 'image/png',
  data: canvas.toBuffer('image/png').toString('base64'),
})
const path = join(dir, 'wan-smoke.mp4')
await writeFile(path, result)
console.log('本机生成成功', path, result.length, 'bytes')
