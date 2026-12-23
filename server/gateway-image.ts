import type { CustomImageSettings } from '../src/customImage.ts'
import { parseImageResponse } from './custom-image-protocol.ts'

function referenceUrl(result: unknown, key: string): string {
  const reply = result as { url?: unknown; error?: unknown } | null
  const value = reply?.url
  const invalid = Error('图片网关未返回有效的 HTTPS 参考图地址。')
  if (
    reply?.error ||
    typeof value !== 'string' ||
    !/^https:\/\/[^\s\\]+$/i.test(value) ||
    !URL.canParse(value)
  )
    throw invalid
  const url = new URL(value)
  if (!url.hostname || url.username || url.password || url.hash) throw invalid
  // Keep the original spelling of signed CDN URLs. Never forward a reflected
  // model key to a generation prompt, even if the upload response encoded it.
  if (key) {
    let decoded: string
    try {
      decoded = decodeURIComponent(value)
    } catch {
      throw invalid
    }
    if (value.includes(key) || decoded.includes(key)) throw invalid
  }
  return value
}

// The caller supplies one bounded, authenticated transport for the entire job.
export async function gatewayImage(
  settings: CustomImageSettings,
  key: string,
  prompt: string,
  ratio: string,
  refs: { mime_type: string; data: string }[],
  request: (url: string, init: RequestInit) => Promise<unknown>,
): Promise<string> {
  const { url, model } = settings
  const headers: Record<string, string> = {}
  if (key && !settings.noKey) headers.Authorization = 'Bearer ' + key
  const images = settings.references ? refs : []
  if (
    images.some(
      ({ mime_type, data }) =>
        !/^image\/(png|jpeg|webp)$/.test(mime_type) ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data) ||
        data.length % 4 === 1,
    )
  )
    throw Error('图片网关参考图仅支持有效的 PNG、JPEG 或 WebP。')
  const urls: string[] = []
  for (const { mime_type, data } of images) {
    const result = await request(url + '/images/references', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': mime_type },
      body: Buffer.from(data, 'base64'),
    })
    urls.push(referenceUrl(result, key))
  }

  const body: Record<string, unknown> = {
    model,
    prompt: prompt + '\n请按 ' + ratio + ' 画幅构图。',
    stream: false,
  }
  if (!settings.omitCount) body.n = 1
  if (settings.disableWatermark) body.watermark = false
  if (settings.size === 'ratio') body.size = ratio
  if (settings.resolutionField && settings.resolution) body[settings.resolutionField] = settings.resolution
  if (urls.length) body[settings.referenceField ?? 'image_urls'] = urls
  const result = await request(url + '/images/generations', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return parseImageResponse('images', result)
}
