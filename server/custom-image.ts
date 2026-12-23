import {
  imageModelId,
  imageSettings,
  sameImageEndpoint,
  type CustomImageSettings,
  type CustomImageStatus,
} from '../src/customImage.ts'
import { imageTimeout } from '../src/timeouts.ts'
import { withDeadline } from './deadline.ts'
import { modelFetch } from './model-transport.ts'
import { buildImageRequest, parseImageResponse } from './custom-image-protocol.ts'
import { readLimitedJson, toImageDataURL } from './custom-image-output.ts'
import { gatewayImage } from './gateway-image.ts'

export type CustomImageConfig = { customImage?: CustomImageSettings; customImageKey?: string }

export function updateImageConfig<T extends CustomImageConfig>(
  current: T,
  input: Record<string, unknown>,
  testing = false,
): T {
  if (!Object.hasOwn(input, 'customImage')) {
    if (testing || 'customImageKey' in input) throw Error('请填写自定义图片 API 设置。')
    return current
  }
  const next = { ...current }
  if (input.customImage === null && !testing) {
    delete next.customImage
    delete next.customImageKey
    return next
  }
  const settings = imageSettings(input.customImage, testing)
  const entered = input.customImageKey
  if (
    entered !== undefined &&
    (typeof entered !== 'string' || entered.length > 2048 || /[^\x21-\x7e]/.test(entered))
  )
    throw Error('图片 API Key 格式有误，请检查空格或换行。')
  // A saved key belongs solely to the configured base path and protocol.
  const previous = sameImageEndpoint(current.customImage, settings) ? current.customImageKey : undefined
  next.customImageKey = settings.noKey ? undefined : entered === undefined ? previous : entered || undefined
  next.customImage = settings
  return next
}

export function customImageStatus(config: CustomImageConfig): CustomImageStatus {
  const s = config.customImage
  const hasKey = !!config.customImageKey
  const ready = !!(s?.model && (s.noKey || hasKey))
  const detail = !s
    ? '请填写图片 API 地址和模型 ID。'
    : !ready
      ? '请填写图片 API Key，或选择无需密钥。'
      : '已配置 · ' + new URL(s.url).host
  return { settings: s, model: s?.model, hasKey, ready, references: !!s?.references, detail }
}

async function checkedJson(url: string, init: RequestInit, signal: AbortSignal, test = false) {
  let response: Response
  try {
    response = await modelFetch(url, { ...init, credentials: 'omit' }, signal)
  } catch {
    signal.throwIfAborted()
    throw Error('无法连接自定义图片 API，请检查网络、地址和证书。接口地址不能跳转。')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    const reason: Record<number, string> = {
      400: '请检查接口格式、模型 ID、尺寸和参考图选项。',
      401: '请检查图片 API Key。',
      403: '请检查访问权限和模型授权。',
      404: test ? '服务未提供模型列表或地址错误。可核对后手动填写模型 ID。' : '请检查接口路径和模型 ID。',
      405: '此服务不支持该请求方式。',
      413: '参考图过大。',
      429: '请检查用量或稍后再试。',
    }
    throw Error(
      '自定义图片 API 请求失败（' +
        response.status +
        '），' +
        (reason[response.status] || '请检查服务端状态。'),
    )
  }
  return readLimitedJson(response, signal, (test ? 4 : 46) * 1024 * 1024)
}

function requireSettings(config: CustomImageConfig) {
  const s = config.customImage
  if (!s || (!s.noKey && !config.customImageKey)) throw Error(customImageStatus(config).detail)
  return s
}

// User-initiated discovery only. Never use a paid generation request for this test.
export function testImageConnection(config: CustomImageConfig, signal: AbortSignal) {
  const s = requireSettings(config)
  const headers: Record<string, string> = { Accept: 'application/json' }
  const key = config.customImageKey
  if (key) {
    if (s.protocol === 'gemini') headers['x-goog-api-key'] = key
    else headers.Authorization = 'Bearer ' + key
  }
  return withDeadline(signal, 1, '图片接口测试', async (deadline) => {
    const result = (await checkedJson(s.url + '/models', { method: 'GET', headers }, deadline, true)) as {
      data?: unknown
      models?: unknown
    } | null
    const list = s.protocol === 'gemini' ? result?.models : result?.data
    if (!Array.isArray(list)) throw Error('未读到兼容的模型列表。若服务不提供列表，可手动填写模型 ID。')
    const ids = new Set<string>()
    for (const entry of list) {
      const id = s.protocol === 'gemini' ? entry?.name : entry?.id
      if (typeof id === 'string' && id.length <= 192 && imageModelId.test(id) && !(key && id.includes(key)))
        ids.add(s.protocol === 'gemini' ? id.replace(/^models\//, '') : id)
    }
    return { models: [...ids].slice(0, 500), count: ids.size, matched: ids.has(s.model) }
  })
}

export function customImage(
  config: CustomImageConfig,
  prompt: string,
  ratio: string,
  refs: { mime_type: string; data: string }[],
  signal: AbortSignal,
) {
  const s = requireSettings(config)
  if (!s.references && refs.length) throw Error('未启用参考图，请检查图片 API 设置再试。')
  if (refs.length > 2) throw Error('自定义图片 API 最多接收两张参考图。')
  return withDeadline(signal, imageTimeout, '自定义图片生成', async (deadline) => {
    if (s.protocol === 'gateway') {
      const source = await gatewayImage(s, config.customImageKey || '', prompt, ratio, refs, (url, init) =>
        checkedJson(url, init, deadline),
      )
      return toImageDataURL(source, s.url, deadline)
    }
    const { url, init } = buildImageRequest(s, config.customImageKey || '', prompt, ratio, refs)
    const result = await checkedJson(url, init, deadline)
    const source = parseImageResponse(s.protocol, result)
    return toImageDataURL(source, s.url, deadline)
  })
}
