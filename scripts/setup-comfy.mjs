// Windows only. Isolated portable install, no system Python, persistent PATH
// changes or unverified model files. Only 14B opts into the pinned GGUF loader.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, open, rename, rm, stat, statfs } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../.local/', import.meta.url))
const home = join(root, 'ComfyUI_windows_portable')
const cache = join(root, 'comfy-downloads')
const models = join(home, 'ComfyUI', 'models')
const hf =
  'https://huggingface.co/Comfy-Org/Wan-2.2/resolve/5df3a4a3ed0628002308022198249dbbbd045d09/split_files/'
const release = 'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.49.0/'
const archive = 'ComfyUI_windows_portable_nvidia.7z'
const portable = [archive, 2061674932, 'e9b0c0ca2cb171082f814489e106e377aaa20034aa3a9acb3ffd32667e95405d']
const encoder = [
  'text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  6735906897,
  'c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68',
]
const videoFiles = [
  [
    'vae/wan2.2_vae.safetensors',
    1409400960,
    'e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156',
  ],
  encoder,
  [
    'diffusion_models/wan2.2_ti2v_5B_fp16.safetensors',
    9999658848,
    '456f901338bd9eadbded3828b819109a9b68e8a525ca5cf8d0049a69fcfeca1e',
  ],
]
const quant =
  'https://huggingface.co/QuantStack/Wan2.2-I2V-A14B-GGUF/resolve/6c6717459277b9cd1f72579d78a0fd62a79e57dc/'
const video14Files = [
  encoder,
  [
    'diffusion_models/Wan2.2-I2V-A14B-HighNoise-Q4_K_M.gguf',
    9651728896,
    '836250abfaa3411694e2c9cf3a0cc18265329d5156d81aa116d5366b0f8f02e7',
    quant + 'HighNoise/Wan2.2-I2V-A14B-HighNoise-Q4_K_M.gguf',
  ],
  [
    'diffusion_models/Wan2.2-I2V-A14B-LowNoise-Q4_K_M.gguf',
    9651728896,
    'e2f98d834af009d035c6b0918268f2eba0aa8a63025ce942277e2384d40b0866',
    quant + 'LowNoise/Wan2.2-I2V-A14B-LowNoise-Q4_K_M.gguf',
  ],
  [
    'vae/wan_2.1_vae.safetensors',
    253815318,
    '2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b',
  ],
]
// Comfy-Org's Wan 2.2 I2V 4-step template uses separate adapters per expert.
const lightFiles = [
  [
    'loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors',
    1226977424,
    'd176c808d6fc461999b68e321efcb7501b20b8c3797523ed0df14f7d1deff11e',
  ],
  [
    'loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors',
    1226977424,
    '024f21de095bc8fad9809ded3e9e49a2e170dcf27075da8145ba7d60d8aab7f9',
  ],
]
const options = { windowsHide: true, maxBuffer: 1024 * 1024 }
const curl = join(process.env.SystemRoot, 'System32', 'curl.exe')
const sevenZip = join(process.env.ProgramFiles, '7-Zip', '7z.exe')
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe')
const chunk = 64 * 1024 * 1024
const sizeOf = (file) =>
  stat(file).then(
    (s) => s.size,
    () => 0,
  )

async function check(path, hash) {
  const digest = createHash('sha256')
  for await (const b of createReadStream(path)) digest.update(b)
  assert.equal(digest.digest('hex'), hash, '文件校验失败，已停止使用 ' + path)
}

async function download(path, size, hash, source) {
  const isArchive = path === archive
  const target = join(
    isArchive ? cache : existsSync(join(models, path)) ? models : join(cache, 'verified'),
    path,
  )
  const url = source ?? (isArchive ? release : hf) + path
  if (source) assert.equal(new URL(source).origin, 'https://huggingface.co')
  await mkdir(dirname(target), { recursive: true })
  if (existsSync(target)) {
    await check(target, hash)
    console.log('已校验', path)
    return target
  }
  const folder = join(cache, hash)
  await mkdir(folder, { recursive: true })
  const parts = Array.from({ length: Math.ceil(size / chunk) }, (_, i) => join(folder, String(i) + '.part'))
  let next = 0,
    bytes = 0,
    reported = 0
  const start = Date.now()
  async function worker() {
    while (next < parts.length) {
      const i = next++,
        file = parts[i],
        first = i * chunk,
        last = Math.min(size, first + chunk) - 1,
        count = last - first + 1
      if ((await sizeOf(file)) !== count) {
        const args = [
          '-q',
          '-fsSL',
          '--proto',
          '=https',
          '--proto-redir',
          '=https',
          '--retry',
          '4',
          '--retry-all-errors',
          '--connect-timeout',
          '60',
          '--max-time',
          '3600',
          '--speed-time',
          '180',
          '--speed-limit',
          '4096',
          '--range',
          first + '-' + last,
          '--max-filesize',
          String(count),
          '--output',
          file,
          '--write-out',
          '%{http_code}',
          url,
        ]
        const { stdout } = await exec(curl, args, options)
        assert.equal(stdout, '206', '下载源不支持断点续传')
        assert.equal(await sizeOf(file), count, '下载片段不完整')
      }
      bytes += count
      if (Date.now() - reported > 10000 || bytes === size) {
        reported = Date.now()
        console.log(
          path,
          Math.floor((bytes * 100) / size) + '%',
          Math.round(bytes / 1048576) + ' MiB',
          Math.round((reported - start) / 1000) + 's',
        )
      }
    }
  }
  const workers = await Promise.allSettled(Array.from({ length: 8 }, worker))
  const failed = workers.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
  const pending = join(folder, 'verified.tmp')
  const output = await open(pending, 'w')
  const digest = createHash('sha256')
  try {
    for (const part of parts) {
      for await (const b of createReadStream(part, { highWaterMark: 2 * 1024 * 1024 })) {
        digest.update(b)
        await output.writeFile(b)
      }
    }
  } finally {
    await output.close()
  }
  const ok = digest.digest('hex') === hash
  if (!ok) {
    await rm(pending)
    for (const part of parts) await rm(part)
    throw Error('文件校验失败，下载片段已弃用 ' + path)
  }
  await rename(pending, target)
  for (const part of parts) await rm(part)
  console.log('SHA256 OK', path)
  return target
}

assert.equal(process.platform, 'win32')
const mode = process.argv[2] ?? 'video'
const { imageFiles } = await import('./comfy-image-files.mjs')
const soundVideoFiles = [
  encoder,
  video14Files[3],
  [
    'audio_encoders/wav2vec2_large_english_fp16.safetensors',
    630997322,
    'f0017a43ea57ef6b3d4866be607844bbd8cada6d30966f7d70044ed0d63d3f9e',
  ],
  [
    'loras/wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors',
    1226977424,
    '698321cb86bd30c4af06c9b84e656a1048c8cb54e06d50694536fb5de37fde41',
  ],
  [
    'diffusion_models/wan2.2_s2v_14B_fp8_scaled.safetensors',
    16394832474,
    '140e75af5534ac3d91e710d9df756f7032addd64b341ba2c1c70e3e6da9aa216',
  ],
]
const groups = {
  s2v: soundVideoFiles,
  runtime: [],
  video: videoFiles,
  '14b': video14Files,
  lightx2v: [...video14Files, ...lightFiles],
  ...imageFiles,
  images: Object.values(imageFiles).flat(),
}
if (!Object.hasOwn(groups, mode)) throw Error('未知的本机模型。')
const files = [...new Map(groups[mode].map((row) => [row[0], row])).values()]
await mkdir(cache, { recursive: true })
const disk = await statfs(root)
const installed = existsSync(join(home, 'ComfyUI', 'main.py'))
const remaining = files.filter(
  ([name]) => !existsSync(join(models, name)) && !existsSync(join(cache, 'verified', name)),
)
const needed =
  remaining.reduce((sum, [, size]) => sum + size, 0) +
  Math.max(0, ...remaining.map(([, size]) => size)) +
  (installed ? 0 : 12 * 1024 ** 3)
if (disk.bavail * disk.bsize < needed)
  throw Error('可用空间不足，本次安装建议至少预留 ' + Math.ceil(needed / 1024 ** 3) + ' GiB。')
if (!installed) {
  await download(...portable)
  const stage = join(cache, 'portable')
  await mkdir(stage, { recursive: true })
  console.log('正在解压 ComfyUI 便携版…')
  const extraction = { ...options, cwd: cache }
  try {
    if (existsSync(sevenZip))
      await exec(sevenZip, ['x', archive, '-oportable', '-y', '-bso0', '-bsp0'], extraction)
    else await exec(tar, ['-xf', archive, '-C', 'portable'], extraction)
  } catch (err) {
    throw Error(
      '便携版解压失败，请检查磁盘空间和 7-Zip 版本。' + String(err.stderr || err.message).slice(0, 320),
    )
  }
  await rename(join(stage, 'ComfyUI_windows_portable'), home)
  console.log('便携版已解压', home)
}
// Detect incompatible installations before transferring the 19 GB GGUF pair.
if (mode === '14b' || mode === 'lightx2v') {
  const { installGGUF } = await import('./comfy-gguf.mjs')
  await installGGUF()
}
for (const f of files) {
  const [name] = f
  await download(...f)
  const file = join(models, name)
  if (existsSync(file)) continue
  await mkdir(dirname(file), { recursive: true })
  await rename(join(cache, 'verified', name), file)
}
if (mode === 's2v') {
  const { buildWanDeltas } = await import('./wan-s2v-weights.mjs')
  await buildWanDeltas(models)
}
if (mode === 's2v') console.log('Wan 2.2 S2V 14B、Wav2Vec2 和 4 步适配器已校验。请刷新本机接入。')
else if (mode === 'runtime') console.log('ComfyUI 便携版运行环境已就绪。')
else if (mode === 'lightx2v') console.log('A14B 与 LightX2V 4 步加速组件已校验。请在模型接入中刷新状态。')
else if (mode === '14b') console.log('Wan 2.2 I2V A14B Q4_K_M 安装完成。请在队列空闲时重启本机 ComfyUI。')
else console.log(mode === 'video' ? 'ComfyUI 与 Wan 2.2 5B 安装完成。' : 'ComfyUI 图片模型安装完成。')
