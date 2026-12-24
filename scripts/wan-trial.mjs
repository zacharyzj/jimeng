// Run one reproducible local shot. This entry point never exposes seeds,
// adapter strengths, filesystem paths or arbitrary graphs over HTTP.
import { readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { wan14Model, wanWorkflow } from '../server/comfy-workflow.ts'
import { comfyVideo } from '../server/comfy.ts'
import { comfyVideoTimeout } from '../src/timeouts.ts'

const [file, mode, ...extra] = process.argv.slice(2)
if (!file?.endsWith('.json') || !['--check', '--render'].includes(mode) || extra.length)
  throw Error('用法 node scripts/wan-trial.mjs 镜头.json --check 或 --render')
const dir = dirname(resolve(file))
const output = resolve(file.slice(0, -5) + '.mp4')
const input = JSON.parse(await readFile(file, 'utf8'))
const { model, seed, prompt, seconds, ratio, resolution, lightx2v, lowNoiseStrength } = input
if (
  model !== wan14Model ||
  typeof lightx2v !== 'boolean' ||
  typeof prompt !== 'string' ||
  !prompt.trim() ||
  prompt.length > 4000
)
  throw Error('请指定 A14B 模型、是否加速以及 1 到 4000 字的动作说明。')
async function png(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(name))
    throw Error('图像应为同目录下的 PNG 文件，仅填写不含扩展名的英文、数字、下划线或短横线文件名。')
  const path = join(dir, name + '.png')
  const info = await stat(path)
  if (!info.isFile() || info.size > 12 * 1024 ** 2) throw Error('请使用 12 MB 以内的 PNG。')
  const bytes = await readFile(path)
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error('文件不是 PNG。')
  console.log(name, createHash('sha256').update(bytes).digest('hex'))
  return { mime_type: 'image/png', data: bytes.toString('base64') }
}
const config = { model, seed, prompt, seconds, ratio, resolution, lightx2v, lowNoiseStrength }
const frame = await png(input.frame)
const endFrame = input.tail === undefined ? undefined : await png(input.tail)
const graph = wanWorkflow({ ...config, image: 'start.png', endImage: endFrame ? 'end.png' : undefined })
console.log(
  graph['8'].class_type,
  'seed',
  seed,
  lightx2v ? '4 steps' : '20 steps',
  graph['19']?.inputs.strength_model ?? '',
)
if (mode === '--render') {
  if (existsSync(output)) throw Error('已有同名视频。请另存一份参数文件后再试。')
  const start = Date.now()
  const clip = await comfyVideo(
    { ...config, frame, endFrame },
    AbortSignal.timeout(comfyVideoTimeout * 60_000),
    seed,
  )
  await writeFile(output, Buffer.from(clip.split(',')[1], 'base64'), { flag: 'wx' })
  console.log(output, ((Date.now() - start) / 1000).toFixed(1) + 's')
}
