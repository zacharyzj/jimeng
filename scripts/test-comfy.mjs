import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { comfySmoke, comfyStatus } from '../server/comfy.ts'
import { wan14Model, wanModel } from '../src/media.ts'
import { comfyVideoTimeout } from '../src/timeouts.ts'
import { createCanvas } from '@napi-rs/canvas'

const dir = fileURLToPath(new URL('../.local/', import.meta.url))
await mkdir(dir, { recursive: true })
const choice = process.argv[2] ?? '5b'
if (!['5b', '14b', 'lightx2v'].includes(choice)) throw Error('请指定测试模型 5b、14b 或 lightx2v。')
const fast = choice === 'lightx2v'
const model = choice === '5b' ? wanModel : wan14Model
const status = await comfyStatus()
const state = fast ? status.lightx2v : status.videos[model.id]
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
const result = await comfySmoke(
  AbortSignal.timeout(comfyVideoTimeout * 60_000),
  {
    mime_type: 'image/png',
    data: canvas.toBuffer('image/png').toString('base64'),
  },
  model.id,
  fast,
)
const path = join(
  dir,
  fast ? 'wan14-lightx2v-smoke.mp4' : choice === '14b' ? 'wan14-smoke.mp4' : 'wan-smoke.mp4',
)
await writeFile(path, result)
console.log('本机生成成功', path, result.length, 'bytes')
