export type CustomImageSettings = {
  url: string
  model: string
  protocol: 'images' | 'chat' | 'gemini' | 'gateway'
  size: 'auto' | 'ratio'
  resolutionField?: 'resolution' | 'quality' | 'size'
  resolution?: '1K' | '2K' | '4K'
  referenceField?: 'image_urls' | 'image'
  omitCount?: boolean
  disableWatermark?: boolean
  references: boolean
  noKey?: boolean
}

export type CustomImageStatus = {
  ready: boolean
  detail: string
  hasKey?: boolean
  model?: string
  references: boolean
  settings?: CustomImageSettings
}

export const blankImageSettings: CustomImageSettings = {
  url: '',
  model: '',
  protocol: 'images',
  size: 'auto',
  references: false,
}

export const imageProtocols = {
  images: 'Images · 标准接口',
  gateway: 'Images · 自定义参数',
  chat: 'Chat Completions',
  gemini: 'GenerateContent',
}

export const imageModelId = /^[a-zA-Z0-9][\w.:-]*(?:\/[a-zA-Z0-9][\w.:-]*)*$/

// Only normalized public preferences are persisted. Never store a URL containing a query or login.
export function imageSettings(raw: unknown, testing = false): CustomImageSettings {
  if (!raw || typeof raw !== 'object') throw Error('请填写自定义图片 API 设置。')
  const {
    protocol,
    model,
    url,
    references,
    size,
    noKey,
    resolution,
    resolutionField,
    referenceField,
    omitCount,
    disableWatermark,
  } = raw as CustomImageSettings
  if (
    typeof protocol !== 'string' ||
    !Object.hasOwn(imageProtocols, protocol) ||
    !['ratio', 'auto'].includes(size) ||
    (resolution !== undefined && !['1K', '2K', '4K'].includes(resolution)) ||
    (resolutionField !== undefined && !['resolution', 'quality', 'size'].includes(resolutionField)) ||
    (referenceField !== undefined && !['image_urls', 'image'].includes(referenceField)) ||
    (omitCount !== undefined && typeof omitCount !== 'boolean') ||
    (disableWatermark !== undefined && typeof disableWatermark !== 'boolean') ||
    typeof references !== 'boolean' ||
    (noKey !== undefined && typeof noKey !== 'boolean')
  )
    throw Error('自定义图片 API 配置格式有误。')
  if (
    protocol === 'gateway' &&
    (!!resolution !== !!resolutionField || (size === 'ratio' && resolutionField === 'size'))
  )
    throw Error('请同时选择分辨率参数和值。size 只能用于画幅或固定分辨率中的一项。')
  if (
    typeof model !== 'string' ||
    model.length > 192 ||
    (!(testing && !model.trim()) && !imageModelId.test(model.trim()))
  )
    throw Error('请填写服务商提供的图片模型 ID，可包含组织名和斜杠。')
  if (
    typeof url !== 'string' ||
    url.length > 1024 ||
    !/^https?:\/\/[^\s\\?#]+$/i.test(url.trim()) ||
    !URL.canParse(url.trim())
  )
    throw Error('请填写完整的图片 API 地址，地址中不要包含参数、密钥或片段。')
  const base = new URL(url.trim())
  if (
    base.username ||
    base.password ||
    (base.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  )
    throw Error('图片 API 请使用 HTTPS。本机 localhost、127.0.0.1 或 [::1] 支持 HTTP。请单独填写密钥。')
  const path = base.pathname.replace(/\/+$/, '')
  if (/\/images\/(?:generations|edits)\/async$/i.test(path)) throw Error('请使用同步图片接口或基础地址。')
  const route = path.match(
    /\/(images\/(?:generations|edits)|chat\/completions|models\/[^/]+:generateContent)$/i,
  )
  if (route) {
    const expected = /^\/images/i.test(route[0]) ? 'images' : /^\/chat/i.test(route[0]) ? 'chat' : 'gemini'
    if (protocol !== expected && !(protocol === 'gateway' && route[0] === '/images/generations'))
      throw Error('地址与所选接口格式不符，请检查协议或只填写基础地址。')
  }
  const prefix = route ? path.slice(0, route.index) : path
  return {
    url: base.origin + prefix,
    model: model.trim(),
    protocol,
    references,
    size,
    ...(protocol === 'gateway' && resolutionField ? { resolutionField, resolution } : {}),
    ...(protocol === 'gateway' && referenceField ? { referenceField } : {}),
    ...(protocol === 'gateway' && omitCount ? { omitCount: true } : {}),
    ...(protocol === 'gateway' && disableWatermark ? { disableWatermark: true } : {}),
    ...(noKey ? { noKey: true } : {}),
  }
}

export function sameImageEndpoint(a: CustomImageSettings | undefined, b: CustomImageSettings) {
  return a?.url === b.url && a.protocol === b.protocol && !b.noKey
}
