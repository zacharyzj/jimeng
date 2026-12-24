import timers from 'node:timers/promises'
import { modelFetch } from './model-transport.ts'
import { withDeadline } from './deadline.ts'
import { defaultTextTimeout, imageTimeout, videoTimeout, isTimeout } from '../src/timeouts.ts'
import { labels } from '../src/project.ts'
import type { AgentOptions, Reference } from '../src/types.ts'
import { cliStatus, cliText } from './cli.ts'
import { agyImage } from './agy-media.ts'
import { codexImage } from './codex-media.ts'
import { comfyImage, comfyVideo } from './comfy.ts'
import { customImage, type CustomImageConfig } from './custom-image.ts'
import type { CustomVideoConfig } from './custom-video.ts'
import { checkedSoundInput } from './wan-input.ts'
import { wanSoundModel } from '../src/media.ts'
import { antigravityImageCommand, codexImageCommand, checkedMedia, type MediaRequest } from './media.ts'
import { geminiMediaModels, wan14Model } from '../src/media.ts'

export { login } from './cli.ts'

export type Config = CustomImageConfig &
  CustomVideoConfig & {
    textTimeoutMinutes?: number
    geminiKey?: string
    preferGeminiCli?: boolean
    deepseekKey?: string
    codexModel?: string
    geminiModel?: string
    deepseekModel?: string
    imageModel?: string
    videoModel?: string
  }
type Provider = 'codex' | 'gemini' | 'deepseek' | 'antigravity' | 'harness'
type Status = { ready: boolean; detail: string; cli?: boolean; api?: boolean; unverified?: boolean }
type Media = { type: 'image' | 'video'; mime_type: string; data: string }

const geminiKey = (config: Config) => config.geminiKey?.trim() || process.env.GEMINI_API_KEY?.trim()
const deepseekKey = (config: Config) => config.deepseekKey?.trim() || process.env.DEEPSEEK_API_KEY?.trim()
export const usesGeminiCLI = (config: Config) => !!config.preferGeminiCli || !geminiKey(config)

export async function status(config: Config): Promise<Record<Provider, Status>> {
  const [codex, gemini, antigravity, harness] = await Promise.all([
    cliStatus('codex'),
    cliStatus('gemini'),
    cliStatus('antigravity'),
    cliStatus('harness'),
  ])
  const hasGeminiKey = Boolean(geminiKey(config))
  const api = Boolean(deepseekKey(config))
  return {
    codex,
    antigravity,
    harness,
    gemini:
      hasGeminiKey && !config.preferGeminiCli
        ? { ready: true, cli: gemini.cli, api: true, detail: '已配置 Gemini API Key' }
        : { ...gemini, api: hasGeminiKey },
    deepseek: { ready: api, api, detail: api ? '已配置 DeepSeek API Key' : '请配置 DeepSeek API Key' },
  }
}

function model(value: string | undefined) {
  const id = value?.trim()
  if (id && !/^[a-z\d][\w./:-]{0,127}$/i.test(id)) throw new Error('请检查模型名称。')
  return id
}

function media(refs: Reference[]): Media[] {
  return refs
    .filter((ref) => ref.type !== 'text')
    .map((ref) => {
      const match = /^data:(image\/(?:png|jpeg|webp)|video\/(?:mp4|webm|quicktime));base64,/.exec(ref.data)
      if (!match || !match[1].startsWith(ref.type + '/')) {
        throw new Error('参考素材格式错误，请使用 PNG、JPEG、WebP、MP4、WebM 或 MOV。')
      }
      const data = ref.data.slice(match[0].length)
      if (!data || /[^A-Za-z0-9+/=]/.test(data)) throw new Error('无法读取参考素材。')
      return { type: ref.type as Media['type'], mime_type: match[1], data }
    })
}

// Keep credentials out of URLs and errors. Neither remote errors nor CLI logs
// should appear in a project, since they can also contain private script text.
async function request(url: string, options: RequestInit, signal: AbortSignal) {
  signal.throwIfAborted()
  let response: Response
  try {
    response = await modelFetch(url, options, signal)
  } catch (error) {
    signal.throwIfAborted()
    if (isTimeout(error)) throw error
    throw new Error('连接模型服务失败，请检查网络。')
  }
  if (!response.ok) {
    await response.body?.cancel()
    const messages: Record<number, string> = {
      400: '请检查模型名称、输入内容和素材格式。',
      401: '请检查 API Key。',
      402: '请检查账户余额。',
      403: '请检查账户权限和可用地区。',
      404: '找不到指定模型或文件。',
      408: '服务端请求超时，请检查网络后重试。',
      413: '请压缩参考素材。',
      429: '请求过于频繁或额度不足。',
      504: '模型服务的网关超时，请检查任务状态后再重试。',
    }
    throw new Error(
      '模型请求失败（' + response.status + '），' + (messages[response.status] || '请稍后再试。'),
    )
  }
  return response
}

async function json(response: Response, signal: AbortSignal) {
  try {
    return await response.json()
  } catch (error) {
    signal.throwIfAborted()
    if (isTimeout(error)) throw error
    throw new Error('模型响应不完整，请稍后重试。')
  }
}

async function post(url: string, headers: Record<string, string>, body: object, signal: AbortSignal) {
  const response = await request(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    },
    signal,
  )
  return json(response, signal)
}

// https://aistudio.google.com/docs/omni#retrieving-videos-with-an-uri
// Extract only the file ID. Never forward credentials to a provider-supplied
// address or follow redirects, including a downloadUri from the Files metadata.
async function downloadVideo(uri: string, mime: string, key: string, signal: AbortSignal) {
  const id =
    /^(?:https:\/\/generativelanguage\.googleapis\.com\/v1beta\/)?files\/([a-zA-Z0-9-]{1,64})(?::download\?alt=media)?$/.exec(
      uri,
    )?.[1]
  if (!id) throw new Error('Gemini 视频地址不受支持。')
  const url = 'https://generativelanguage.googleapis.com/v1beta/files/' + id
  const options = { method: 'GET', headers: { 'x-goog-api-key': key } }
  // Polling and download share the original generation deadline and cancellation.
  while (true) {
    const file = await json(await request(url, options, signal), signal)
    if (file?.state === 'ACTIVE') break
    if (file?.state !== 'PROCESSING') throw new Error('Gemini 视频文件处理失败。')
    await timers.setTimeout(5000, undefined, { signal })
  }
  const response = await request(url + ':download?alt=media', options, signal)
  const type = response.headers.get('content-type')?.split(';')[0]
  if (type && type !== mime && type !== 'application/octet-stream') {
    await response.body?.cancel()
    throw new Error('视频下载格式错误。')
  }
  const bytes = await response.arrayBuffer()
  if (!bytes.byteLength) throw new Error('未下载到视频内容。')
  return 'data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64')
}

type Content = { type: string; text?: string; mime_type?: string; data?: string; uri?: string }
type Interaction = {
  status?: string
  steps?: { type: string; content?: Content[] }[]
  output_video?: Content
}
type Format =
  | { type: 'image'; aspect_ratio: string; image_size?: string }
  | { type: 'video'; aspect_ratio: string; duration: string; delivery: 'uri'; resolution?: string }

async function gemini(
  prompt: string,
  refs: Media[],
  config: Config,
  signal: AbortSignal,
  format?: Format,
  options?: AgentOptions,
) {
  const key = geminiKey(config)
  if (!key) throw new Error('生成图片或视频需要配置 Gemini API Key。')
  const models = {
    text: options?.model || config.geminiModel || process.env.GEMINI_MODEL || 'gemini-helium',
    image: config.imageModel || process.env.GEMINI_IMAGE_MODEL || geminiMediaModels.image[0].id,
    video: config.videoModel || process.env.GEMINI_VIDEO_MODEL || geminiMediaModels.video[0].id,
  }
  const type = format?.type || 'text'
  const result: Interaction = await post(
    'https://generativelanguage.googleapis.com/v1beta/interactions',
    { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
    {
      // Google-hosted video delivery requires a stored interaction.
      model: model(models[type]),
      generation_config: options?.effort ? { thinking_level: options.effort } : undefined,
      store: format?.type === 'video',
      response_format: format,
      input: refs.length ? [{ type: 'text', text: prompt }, ...refs] : prompt,
    },
    signal,
  )
  if (result?.status && result.status !== 'completed')
    throw new Error('Gemini 未完成生成，请检查素材和提示词。')
  const output =
    result?.steps?.filter((step) => step.type === 'model_output').flatMap((step) => step.content || []) || []
  if (type === 'text')
    return output
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('')
      .trim()
  const part =
    output.find((part) => part.type === type && (part.data || (type === 'video' && part.uri))) ||
    (type === 'video' && result?.output_video?.uri
      ? { mime_type: 'video/mp4', ...result.output_video }
      : undefined)
  const allowed = type === 'image' ? ['image/jpeg', 'image/png', 'image/webp'] : ['video/mp4', 'video/webm']
  if (!part?.mime_type || !allowed.includes(part.mime_type)) {
    throw new Error('Gemini 未返回可用的' + (type === 'image' ? '图片' : '视频') + '，请调整模型或提示词。')
  }
  if (type === 'video' && part.uri) return downloadVideo(part.uri, part.mime_type, key, signal)
  return 'data:' + part.mime_type + ';base64,' + part.data
}

async function deepseek(
  prompt: string,
  refs: Media[],
  config: Config,
  signal: AbortSignal,
  options: AgentOptions,
) {
  const key = deepseekKey(config)
  if (!key) throw new Error('请先配置 DeepSeek API Key。')
  const images = refs.map((ref) => ({
    type: 'image_url',
    image_url: { url: 'data:' + ref.mime_type + ';base64,' + ref.data },
  }))
  const content = images.length ? [{ type: 'text', text: prompt }, ...images] : prompt
  const result = await post(
    'https://api.deepseek.com/chat/completions',
    { Authorization: 'Bearer ' + key },
    {
      model: model(options.model || config.deepseekModel || process.env.DEEPSEEK_MODEL || 'deepseek-flash'),
      thinking: options.effort ? { type: options.effort === 'off' ? 'disabled' : 'enabled' } : undefined,
      reasoning_effort: options.effort === 'off' ? undefined : options.effort,
      messages: [{ role: 'user', content }],
      stream: false,
    },
    signal,
  )
  const choice = result?.choices?.[0]
  if (choice?.finish_reason === 'length') throw new Error('回复超出长度限制，请缩小生成范围。')
  return typeof choice?.message?.content === 'string' ? choice.message.content.trim() : ''
}

export async function generate(
  provider: Provider,
  prompt: string,
  refs: Reference[],
  config: Config,
  signal: AbortSignal,
  options: AgentOptions = {},
): Promise<string> {
  return withDeadline(
    signal,
    config.textTimeoutMinutes ?? defaultTextTimeout,
    labels[provider] + ' 文字生成',
    async (deadline) => {
      const attachments = media(refs)
      if ((provider === 'antigravity' || provider === 'harness') && attachments.length) {
        throw new Error('此 CLI 仅接收文字，请移除图片和视频或选择其他编剧。')
      }
      if (provider !== 'gemini' && attachments.some((ref) => ref.type === 'video')) {
        throw new Error('参考视频需要选择 Gemini 编剧，或先移除视频。')
      }
      let result: string
      if (provider === 'antigravity' || provider === 'harness') {
        result = await cliText(provider, prompt, [], options.model, deadline, options.effort)
      } else if (provider === 'deepseek')
        result = await deepseek(prompt, attachments, config, deadline, options)
      else if (provider === 'gemini' && !usesGeminiCLI(config)) {
        result = await gemini(prompt, attachments, config, deadline, undefined, options)
      } else if (provider === 'codex' || provider === 'gemini') {
        const id =
          provider === 'codex'
            ? config.codexModel || process.env.CODEX_MODEL
            : config.geminiModel || process.env.GEMINI_MODEL
        result = await cliText(
          provider,
          prompt,
          attachments,
          options.model || model(id),
          deadline,
          options.effort,
        )
      } else throw new Error('请选择已支持的模型。')
      if (!result) throw new Error('模型未返回正文，请调整提示词后重试。')
      return result
    },
  )
}

export async function generateImage(
  prompt: string,
  refs: Reference[],
  ratio: string,
  config: Config,
  signal: AbortSignal,
  request: MediaRequest = {},
): Promise<string> {
  signal.throwIfAborted()
  const { provider, model, resolution } = checkedMedia('image', request)
  const attachments = media(refs)
  if (provider === 'custom') {
    if (attachments.some((ref) => ref.type !== 'image')) throw Error('自定义图片 API 仅接收图片参考。')
    return customImage(config, prompt, ratio, attachments, signal)
  }
  if (provider === 'comfyui') {
    if (model !== 'z-image-turbo' && model !== 'flux-2-klein-4b') throw Error('本机图片模型不支持。')
    if (attachments.some((a) => a.type !== 'image')) throw Error('本机生图只接收图片参考。')
    return comfyImage({ model, prompt, ratio, refs: attachments }, signal)
  }
  return withDeadline(signal, imageTimeout, labels[provider] + ' 图片生成', async (deadline) => {
    if (provider === 'codex') {
      if (attachments.length > 2 || attachments.some((r) => r.type !== 'image'))
        throw Error('Codex 生图只接收风格图和一张角色参考图。')
      const command = await codexImageCommand()
      deadline.throwIfAborted()
      if (!command) throw Error('请使用 ChatGPT 账号登录 Codex CLI 并确认已启用图片工具。')
      return codexImage(command, prompt, attachments, ratio, deadline)
    }
    if (provider === 'antigravity') {
      if (attachments.length > 2 || attachments.some((r) => r.type !== 'image'))
        throw Error('Antigravity 生图只接收风格图和一张角色参考图。')
      const command = await antigravityImageCommand()
      deadline.throwIfAborted()
      if (!command) throw Error('未检测到 Antigravity 生图工具，请确认 CLI 登录后刷新状态。')
      return agyImage(command, prompt, attachments, ratio, deadline)
    }
    return gemini(prompt, attachments, model ? { ...config, imageModel: model } : config, deadline, {
      type: 'image',
      aspect_ratio: ratio,
      image_size: resolution,
    })
  })
}

export async function generateVideo(
  prompt: string,
  refs: Reference[],
  ratio: string,
  seconds: number,
  config: Config,
  signal: AbortSignal,
  request: MediaRequest = {},
): Promise<string> {
  const { provider, model, resolution } = checkedMedia('video', request)
  if (provider === 'comfyui') {
    if (!Number.isInteger(seconds) || seconds < 3 || seconds > 5) throw Error('ComfyUI 单镜支持 3 至 5 秒。')
    const frames = media(refs)
    if (request.wanEnd) {
      if (refs.length !== 2 || frames.length !== 2 || frames.some((f) => f.type !== 'image'))
        throw Error('首尾帧模式需要依次提供首帧和尾帧两张图片。')
    } else if (frames.length > 1 || frames.some((f) => f.type !== 'image'))
      throw Error('ComfyUI 仅接收一张首帧图片。')
    return comfyVideo(
      {
        model,
        prompt,
        ratio,
        seconds,
        resolution,
        localRun: request.localRun,
        h3Speech: typeof request.h3Speech === 'string' ? request.h3Speech : undefined,
        s2v: model === wanSoundModel.id ? checkedSoundInput(request.s2v, seconds) : undefined,
        frame: frames[0],
        endFrame: frames[1],
        lightx2v: model === wan14Model.id && request.lightx2v !== false,
      },
      signal,
    )
  }
  const duration = Math.round(seconds)
  if (!Number.isFinite(duration) || duration < 3 || duration > 15) {
    throw new Error('Gemini 视频每个镜头支持 3 至 15 秒，请先修改镜头时长。')
  }
  if (refs.filter((ref) => ref.type === 'image').length > 6) throw new Error('每个镜头最多使用 6 张参考图。')
  const [width, height] = ratio.split(':').map(Number)
  return withDeadline(signal, videoTimeout, 'Gemini 视频生成', (deadline) =>
    gemini(prompt, media(refs), model ? { ...config, videoModel: model } : config, deadline, {
      type: 'video',
      resolution,
      delivery: 'uri',
      aspect_ratio: height > width ? '9:16' : '16:9',
      duration: duration + 's',
    }),
  )
}
