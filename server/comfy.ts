import { randomUUID, randomInt } from 'node:crypto'
import timers from 'node:timers/promises'
import { withDeadline } from './deadline.ts'
import { modelFetch } from './model-transport.ts'
import { installed } from './comfy-service.ts'
import { comfyImageTimeout, comfyVideoTimeout } from '../src/timeouts.ts'
import {
  imageFiles,
  imageNodes,
  imageOutput,
  imageWorkflow,
  imageSmokeWorkflow,
  type ComfyImageModel,
} from './comfy-image-workflow.ts'
import type { ComfyModelStatus, ComfyStatus } from '../src/types.ts'
import { comfyVideoModels, wan14Model, wanModel } from '../src/media.ts'
import {
  lightx2vFiles,
  wanFiles,
  wanNodes,
  wan14Files,
  wan14Nodes,
  wanOutput,
  wanSmokeWorkflow,
  wanWorkflow,
} from './comfy-workflow.ts'

type VideoInput = {
  model?: string
  lightx2v?: boolean
  prompt: string
  ratio: string
  seconds: number
  resolution?: string
  frame?: { mime_type: string; data: string }
}
const imageIds = Object.keys(imageFiles) as ComfyImageModel[]
const unavailable = '未检测到本机 ComfyUI，请启动服务后刷新状态。'
const ports = [8188, 8000] as const
type Port = (typeof ports)[number]

// Only fixed loopback endpoints. Do not accept workflow JSON, URLs, headers,
// local paths, node names or server commands from the client.
async function local(port: Port, path: string, signal: AbortSignal, init: RequestInit = {}) {
  signal.throwIfAborted()
  try {
    const response = await modelFetch(
      'http://127.0.0.1:' + port + path,
      { ...init, credentials: 'omit' },
      signal,
    )
    if (response.ok) return response
    await response.body?.cancel()
  } catch {
    signal.throwIfAborted()
    throw Error('本机 ComfyUI 连接中断，请检查运行窗口。')
  }
  throw Error(
    path === '/prompt'
      ? 'ComfyUI 未接受工作流，请检查原生节点版本和模型文件。'
      : '本机 ComfyUI 请求失败，请检查服务状态。',
  )
}

async function limited(response: Response, limit: number) {
  const error = Error('ComfyUI 返回的数据过大或为空。')
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw error
  }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body.getReader()
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) {
        await reader.cancel()
        throw error
      }
      chunks.push(value)
    }
  } catch {
    throw Error('本机 ComfyUI 返回的数据不完整或超过大小限制。')
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size)
}

async function json(port: Port, path: string, signal: AbortSignal, init?: RequestInit) {
  const response = await local(port, path, signal, init)
  const bytes = await limited(response, path === '/object_info' ? 24 * 1024 * 1024 : 4 * 1024 * 1024)
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw Error('本机服务未返回有效的 ComfyUI 数据。')
  }
}

async function probe(port: Port, signal: AbortSignal): Promise<ComfyStatus | undefined> {
  const stats = await json(port, '/system_stats', signal)
  if (!stats?.system?.comfyui_version || !Array.isArray(stats.devices)) return
  const info = await json(port, '/object_info', signal)
  function check(
    nodes: string[],
    files: { unet: string; clip: string; vae: string } | typeof wan14Files,
    fast = false,
  ) {
    const large = 'high' in files
    const install = fast
      ? '。请运行 npm run comfy:lightx2v 后刷新状态。'
      : large
        ? '。请运行 npm run comfy:14b 并重启本机 ComfyUI。'
        : ''
    const missing = nodes.filter((node) => !info?.[node]?.input)
    if (missing.length)
      return { port, ready: false, detail: 'ComfyUI 缺少节点 ' + missing.join('、') + install }
    const required = [
      ...(large
        ? [files.high, files.low].map((file) => ['UnetLoaderGGUF', 'unet_name', file])
        : [['UNETLoader', 'unet_name', files.unet]]),
      ['CLIPLoader', 'clip_name', files.clip],
      ['VAELoader', 'vae_name', files.vae],
      ...(fast ? Object.values(lightx2vFiles).map((file) => ['LoraLoaderModelOnly', 'lora_name', file]) : []),
    ]
    const absent = required.filter(([node, field, file]) => {
      const meta = info[node].input.required?.[field]
      const names = Array.isArray(meta?.[0]) ? meta[0] : meta?.[1]?.options
      return !Array.isArray(names) || !names.includes(file)
    })
    if (absent.length)
      return {
        port,
        ready: false,
        detail: 'ComfyUI 缺少模型 ' + absent.map((row) => row[2]).join('、') + install,
      }
    return { port, ready: true, detail: '本机端口 ' + port }
  }
  const images = Object.fromEntries(imageIds.map((id) => [id, check(imageNodes[id], imageFiles[id])]))
  const gpu = stats.devices.find((d: { type?: string }) => d?.type === 'cuda')
  const hint =
    gpu && gpu.vram_free < 8 * 1024 ** 3 ? '，当前可用显存不足 8 GB，建议先释放显存并选择 480p。' : ''
  const video = check(wanNodes, wanFiles)
  const large = check(wan14Nodes, wan14Files)
  const lightx2v = check([...wan14Nodes, 'LoraLoaderModelOnly'], wan14Files, true)
  if (lightx2v.ready) lightx2v.detail = 'LightX2V 4 步 · ' + lightx2v.detail + hint
  if (video.ready) video.detail = wanModel.label + ' · ' + video.detail + hint
  if (large.ready) large.detail = wan14Model.label + ' · ' + large.detail + hint
  const videos = { [wanModel.id]: video, [wan14Model.id]: large }
  // Legacy clients only understand the top-level 5B status.
  return { ...video, images, videos, lightx2v, model: video.ready ? wanModel.id : undefined }
}

export async function comfyStatus(parent?: AbortSignal): Promise<ComfyStatus> {
  parent?.throwIfAborted()
  const timeout = AbortSignal.timeout(12_000)
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout
  const results = await Promise.all(ports.map((port) => probe(port, signal).catch(() => undefined)))
  parent?.throwIfAborted()
  const main = results.find((r) => r?.ready) ?? results.find(Boolean) ?? { ready: false, detail: unavailable }
  const best = (choices: (ComfyModelStatus | undefined)[]) =>
    choices.find((s) => s?.ready) ?? choices.find(Boolean) ?? { ready: false, detail: unavailable }
  const images = Object.fromEntries(imageIds.map((id) => [id, best(results.map((r) => r?.images?.[id]))]))
  const videos = Object.fromEntries(
    comfyVideoModels.map(({ id }) => [id, best(results.map((r) => r?.videos?.[id]))]),
  )
  // An older ComfyUI may still be serving 5B on 8188. Only offer an
  // isolated 8000 instance if the registered local A14B set is complete.
  const canStart14 = !!results[0] && !results[1] && !videos[wan14Model.id].ready && installed(true)
  // The model and both LoRAs must be visible together on a single port.
  const lightx2v = best(results.filter((r) => r?.videos?.[wan14Model.id]?.ready).map((r) => r?.lightx2v))
  return {
    ...main,
    images,
    videos,
    canStart14,
    lightx2v: videos[wan14Model.id].ready ? lightx2v : videos[wan14Model.id],
  }
}

async function upload(
  port: Port,
  frame: NonNullable<VideoInput['frame']>,
  token: string,
  signal: AbortSignal,
) {
  const ext = /^image\/(png|jpeg|webp)$/.exec(frame.mime_type)?.[1]
  if (
    !ext ||
    !frame.data ||
    frame.data.length > 16 * 1024 * 1024 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(frame.data)
  )
    throw Error('ComfyUI 首帧需要 PNG、JPEG 或 WebP 图片。')
  const filename = 'muxu_' + token + '.' + ext
  const form = new FormData()
  form.append('image', new Blob([Buffer.from(frame.data, 'base64')], { type: frame.mime_type }), filename)
  form.append('type', 'input')
  const result = await json(port, '/upload/image', signal, { method: 'POST', body: form })
  if (result?.name !== filename || result?.subfolder || result?.type !== 'input')
    throw Error('ComfyUI 首帧上传未确认。')
  return filename
}

function resultFile(record: any, token: string, png: boolean) {
  if (record?.status?.status_str === 'error' || record?.status?.status_str === 'failed') {
    if (
      /outofmemory|out of memory|allocation on device|cuda error.*memory/i.test(
        JSON.stringify(record.status.messages),
      )
    ) {
      throw Error(
        png
          ? '本机图片生成内存不足，请释放显存再重试。'
          : '本机显存或内存不足。请释放显存，尝试 480p 和 3 秒镜头。',
      )
    }
    throw Error(
      png ? '本机图片生成失败，请查看 ComfyUI 运行日志。' : '本机视频生成失败，请查看 ComfyUI 运行日志。',
    )
  }
  const output = record?.outputs?.[png ? imageOutput : wanOutput]
  if (!output && !record?.status?.completed) return
  for (const items of [output?.images, output?.videos, output?.gifs]) {
    if (!Array.isArray(items)) continue
    for (const f of items) {
      if (
        f?.type === 'output' &&
        f.subfolder === 'muxu' &&
        typeof f.filename === 'string' &&
        f.filename.startsWith(token + '_') &&
        (png ? /^[a-zA-Z0-9_-]{1,160}\.png$/ : /^[a-zA-Z0-9_-]{1,160}\.mp4$/).test(f.filename)
      )
        return f.filename as string
    }
  }
  throw Error(png ? '未找到本次 ComfyUI 生成的 PNG 文件。' : '未找到本次 ComfyUI 生成的 MP4 文件。')
}

async function execute(input: VideoInput, signal: AbortSignal, smoke = false, seed = randomInt(0, 2 ** 32)) {
  signal.throwIfAborted()
  const model = comfyVideoModels.find((item) => item.id === (input.model || wanModel.id))
  if (!model) throw Error('不支持的 Wan 视频模型。')
  if (input.lightx2v && model.id !== wan14Model.id) throw Error('LightX2V 仅适用于 Wan 2.2 I2V A14B。')
  if (model.id === wan14Model.id && !input.frame)
    throw Error('Wan 2.2 I2V A14B 需要一张首帧，请先设置首帧或使用 FLUX.2 Klein 自动合成。')
  const snapshot = await comfyStatus(signal)
  const state = input.lightx2v ? snapshot.lightx2v : snapshot.videos?.[model.id]
  signal.throwIfAborted()
  const port = ports.find((n) => n === state?.port)
  if (!state?.ready || !port) throw Error(state?.detail || unavailable)
  const token = randomUUID()
  const image = input.frame ? await upload(port, input.frame, token, signal) : undefined
  const brief = {
    model: model.id,
    lightx2v: input.lightx2v,
    prompt: input.prompt,
    seed,
    prefix: 'muxu/' + token,
    image,
  }
  const graph = smoke
    ? wanSmokeWorkflow(brief)
    : wanWorkflow({ ...brief, ratio: input.ratio, seconds: input.seconds, resolution: input.resolution })
  return submit(port, token, graph, signal, false)
}

type ImageInput = {
  model: ComfyImageModel
  prompt: string
  ratio: string
  refs: NonNullable<VideoInput['frame']>[]
}
export async function comfyImage(input: ImageInput, signal: AbortSignal, smoke = false) {
  if (input.refs.length > (input.model === 'z-image-turbo' ? 0 : 2))
    throw Error('Z-Image Turbo 仅支持文生图，FLUX.2 Klein 最多使用两张参考图。')
  return withDeadline(signal, comfyImageTimeout, 'ComfyUI 图片生成', async (deadline) => {
    const state = (await comfyStatus(deadline)).images?.[input.model]
    deadline.throwIfAborted()
    const port = ports.find((p) => p === state?.port)
    if (!state?.ready || !port) throw Error(state?.detail || '请确认本机图片模型是否已安装。')
    const token = randomUUID()
    const images: string[] = []
    for (const frame of input.refs) images.push(await upload(port, frame, randomUUID(), deadline))
    const brief = {
      model: input.model,
      prompt: input.prompt,
      seed: randomInt(0, 2 ** 32),
      prefix: 'muxu/' + token,
      images,
      ratio: input.ratio,
    }
    const graph = smoke ? imageSmokeWorkflow(brief) : imageWorkflow(brief)
    const bytes = await submit(port, token, graph, deadline, true)
    return 'data:image/png;base64,' + bytes.toString('base64')
  })
}

async function submit(port: Port, token: string, graph: object, signal: AbortSignal, png: boolean) {
  let job = token
  try {
    const response = await json(port, '/prompt', signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt_id: token, client_id: randomUUID(), prompt: graph }),
    })
    if (
      typeof response?.prompt_id !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(response.prompt_id)
    )
      throw Error('ComfyUI 没有返回可用的任务编号。')
    job = response.prompt_id
    while (true) {
      const history = await json(port, '/history/' + job, signal)
      const filename = resultFile(history?.[job], token, png)
      if (filename) {
        const query = new URLSearchParams({ filename, subfolder: 'muxu', type: 'output' })
        const file = await local(port, '/view?' + query, signal)
        const mime = file.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
        if (png) {
          if (mime && mime !== 'image/png' && mime !== 'application/octet-stream') {
            await file.body?.cancel()
            throw Error('本机图片格式错误，请确认输出为 PNG。')
          }
          const bytes = await limited(file, 32 * 1024 * 1024)
          if (
            bytes.length < 57 ||
            bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
            bytes.toString('hex', bytes.length - 12) !== '0000000049454e44ae426082' ||
            !bytes.readUInt32BE(16) ||
            !bytes.readUInt32BE(20) ||
            !bytes.includes('IDAT')
          )
            throw Error('本机 PNG 文件损坏。')
          return bytes
        }
        if (mime && mime !== 'video/mp4' && mime !== 'application/octet-stream') {
          await file.body?.cancel()
          throw Error('本机视频格式错误，请确认输出为 MP4。')
        }
        const bytes = await limited(file, 128 * 1024 * 1024)
        if (
          bytes.length < 32 ||
          bytes.toString('ascii', 4, 8) !== 'ftyp' ||
          !/^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(bytes.toString('ascii', 8, 12))
        )
          throw Error('本机视频格式错误，请确认 H.264 编码器可用。')
        return bytes
      }
      await timers.setTimeout(1600, undefined, { signal })
    }
  } finally {
    if (signal.aborted) {
      // This route only cancels our job. Never fall back to a global interrupt.
      await local(port, '/api/jobs/' + job + '/cancel', AbortSignal.timeout(5000), { method: 'POST' })
        .then((r) => r.body?.cancel())
        .catch(() => {})
    }
  }
}

// Local comparison runs can fix the seed. HTTP requests always use a random seed.
export async function comfyVideo(input: VideoInput, signal: AbortSignal, seed?: number) {
  return withDeadline(signal, comfyVideoTimeout, 'ComfyUI 视频生成', async (deadline) => {
    const bytes = await execute(input, deadline, false, seed)
    return 'data:video/mp4;base64,' + bytes.toString('base64')
  })
}

// Local CLI diagnostic only. No API request can change the workflow into a
// test render, pass an arbitrary graph or choose a different destination.
export function comfySmoke(
  signal: AbortSignal,
  frame?: VideoInput['frame'],
  model?: string,
  lightx2v = false,
) {
  return execute(
    {
      prompt: '白色背景，蓝色小球在桌上缓缓滚向右侧，固定机位。',
      seconds: 3,
      ratio: '16:9',
      frame,
      model,
      lightx2v,
    },
    signal,
    true,
  )
}
