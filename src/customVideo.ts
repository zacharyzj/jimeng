import { imageModelId } from './customImage.ts'

export type CustomVideoSettings = {
  url: string
  model: string
  protocol: 'evolink' | 'ark'
  resolution: '480p' | '720p' | '1080p' | '4k'
  mode: 'text' | 'image'
  audio: boolean
  noKey?: boolean
  uploadPath?: string
}
export type CustomVideoStatus = {
  ready: boolean
  detail: string
  model?: string
  hasKey?: boolean
  settings?: CustomVideoSettings
}
export const blankVideoSettings: CustomVideoSettings = {
  url: '',
  model: '',
  protocol: 'evolink',
  resolution: '720p',
  mode: 'text',
  audio: false,
}
export function videoSettings(raw: unknown): CustomVideoSettings {
  if (!raw || typeof raw !== 'object') throw Error('请填写自定义视频 API 设置。')
  const { protocol, url, model, resolution, mode, audio, noKey, uploadPath } = raw as CustomVideoSettings
  if (
    !['evolink', 'ark'].includes(protocol) ||
    !['480p', '720p', '1080p', '4k'].includes(resolution) ||
    !['image', 'text'].includes(mode) ||
    typeof audio !== 'boolean' ||
    (noKey !== undefined && typeof noKey !== 'boolean')
  )
    throw Error('自定义视频接口格式、分辨率或输入方式有误。')
  if (
    typeof url !== 'string' ||
    url.length > 1024 ||
    !/^https?:\/\/[^\s\\?#]+$/i.test(url.trim()) ||
    !URL.canParse(url.trim())
  )
    throw Error('请填写包含版本路径的完整视频 API 基础地址，勿附参数或密钥。')
  const base = new URL(url.trim())
  if (
    base.username ||
    base.password ||
    (base.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  )
    throw Error('视频 API 请使用 HTTPS，本机回环服务可用 HTTP。请单独填写密钥。')
  let path = base.pathname.replace(/\/+$/, '')
  const route = path.match(/\/(videos\/generations|contents\/generations\/tasks)$/)
  if (route) {
    if ((protocol === 'evolink') !== (route[1] === 'videos/generations'))
      throw Error('视频请求路径与所选协议不匹配。')
    path = path.slice(0, route.index)
  }
  if (typeof model !== 'string' || model.length > 192 || !imageModelId.test(model.trim()))
    throw Error('请填写视频模型 ID。')
  const upload = typeof uploadPath === 'string' ? uploadPath.trim() : ''
  const needsUpload = mode === 'image' && protocol === 'evolink'
  if (
    needsUpload &&
    (!/^\/[a-zA-Z0-9_-][\w.-]*(?:\/[a-zA-Z0-9_-][\w.-]*)*$/.test(upload) ||
      upload.length > 256 ||
      /\/(?:videos\/generations|contents\/generations\/tasks)$/.test(upload))
  )
    throw Error('请填写相对基础地址的首帧上传路径，以 / 开头。接口需接收图片二进制并返回 HTTPS 链接。')
  return {
    url: base.origin + path,
    model: model.trim(),
    protocol,
    resolution,
    mode,
    audio,
    ...(noKey ? { noKey: true } : {}),
    ...(needsUpload ? { uploadPath: upload } : {}),
  }
}
export function sameVideoEndpoint(a: CustomVideoSettings | undefined, b: CustomVideoSettings) {
  return a?.url === b.url && a.protocol === b.protocol && !b.noKey
}

export type CloudJob = {
  shotId: string
  token: string
  state: 'submitting' | 'pending' | 'failed' | 'delivered' | 'unknown'
  taskId?: string
  model: string
  resolution: string
  seconds: number
  compatible: boolean
  nextPoll?: number
}
export type CloudPoll = { state: 'pending'; nextPoll: number } | { state: 'completed'; data: string }
