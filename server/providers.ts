import timers from 'node:timers/promises'
import type { Reference } from '../src/types.ts'
import { cliStatus, cliText } from './cli.ts'

export { login } from './cli.ts'

export type Config = {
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
    response = await fetch(url, { ...options, redirect: 'error', signal })
  } catch {
    signal.throwIfAborted()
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
      413: '请压缩参考素材。',
      429: '请求过于频繁或额度不足。',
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
  } catch {
    signal.throwIfAborted()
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
type Format = { type: 'image' | 'video'; aspect_ratio: string; duration?: string; delivery?: 'uri' }

async function gemini(prompt: string, refs: Media[], config: Config, signal: AbortSignal, format?: Format) {
  const key = geminiKey(config)
  if (!key) throw new Error('生成图片或视频需要配置 Gemini API Key。')
  const models = {
    text: config.geminiModel || process.env.GEMINI_MODEL || 'gemini-helium',
    image: config.imageModel || process.env.GEMINI_IMAGE_MODEL || 'gemini-nano-banana-3',
    video: config.videoModel || process.env.GEMINI_VIDEO_MODEL || 'gemini-omni-1.2-flash',
  }
  const type = format?.type || 'text'
  const result: Interaction = await post(
    'https://generativelanguage.googleapis.com/v1beta/interactions',
    { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
    {
      // Google-hosted video delivery requires a stored interaction.
      model: model(models[type]),
      store: format?.delivery === 'uri',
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

async function deepseek(prompt: string, refs: Media[], config: Config, signal: AbortSignal) {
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
      model: model(config.deepseekModel || process.env.DEEPSEEK_MODEL || 'deepseek-flash'),
      messages: [{ role: 'user', content }],
      stream: false,
    },
    signal,
  )
  const choice = result?.choices?.[0]
  if (choice?.finish_reason === 'length') throw new Error('回复超出长度限制，请缩小生成范围。')
  return typeof choice?.message?.content === 'string' ? choice.message.content.trim() : ''
}

function timeout(signal: AbortSignal, minutes: number) {
  signal.throwIfAborted()
  return AbortSignal.any([signal, AbortSignal.timeout(minutes * 60_000)])
}

export async function generate(
  provider: Provider,
  prompt: string,
  refs: Reference[],
  config: Config,
  signal: AbortSignal,
): Promise<string> {
  const deadline = timeout(signal, 5)
  const attachments = media(refs)
  if ((provider === 'antigravity' || provider === 'harness') && attachments.length) {
    throw new Error('此 CLI 仅接收文字，请移除图片和视频或选择其他编剧。')
  }
  if (provider !== 'gemini' && attachments.some((ref) => ref.type === 'video')) {
    throw new Error('参考视频需要选择 Gemini 编剧，或先移除视频。')
  }
  let result: string
  if (provider === 'antigravity' || provider === 'harness') {
    result = await cliText(provider, prompt, [], undefined, deadline)
  } else if (provider === 'deepseek') result = await deepseek(prompt, attachments, config, deadline)
  else if (provider === 'gemini' && !config.preferGeminiCli && geminiKey(config)) {
    result = await gemini(prompt, attachments, config, deadline)
  } else if (provider === 'codex' || provider === 'gemini') {
    const id =
      provider === 'codex'
        ? config.codexModel || process.env.CODEX_MODEL
        : config.geminiModel || process.env.GEMINI_MODEL
    result = await cliText(provider, prompt, attachments, model(id), deadline)
  } else throw new Error('请选择已支持的模型。')
  if (!result) throw new Error('模型未返回正文，请调整提示词后重试。')
  return result
}

export async function generateImage(
  prompt: string,
  refs: Reference[],
  ratio: string,
  config: Config,
  signal: AbortSignal,
): Promise<string> {
  return gemini(prompt, media(refs), config, timeout(signal, 5), { type: 'image', aspect_ratio: ratio })
}

export async function generateVideo(
  prompt: string,
  refs: Reference[],
  ratio: string,
  seconds: number,
  config: Config,
  signal: AbortSignal,
): Promise<string> {
  const duration = Math.round(seconds)
  if (!Number.isFinite(duration) || duration < 3 || duration > 15) {
    throw new Error('Gemini 视频每个镜头支持 3 至 15 秒，请先修改镜头时长。')
  }
  if (refs.filter((ref) => ref.type === 'image').length > 6) throw new Error('每个镜头最多使用 6 张参考图。')
  const [width, height] = ratio.split(':').map(Number)
  return gemini(prompt, media(refs), config, timeout(signal, 12), {
    type: 'video',
    delivery: 'uri',
    aspect_ratio: height > width ? '9:16' : '16:9',
    duration: duration + 's',
  })
}
