import type { CustomImageSettings } from '../src/customImage.ts'

type Reference = { mime_type: string; data: string }

export function buildImageRequest(
  settings: CustomImageSettings,
  key: string,
  prompt: string,
  ratio: string,
  refs: Reference[],
): { url: string; init: RequestInit } {
  const { url, model, protocol } = settings
  const images = settings.references ? refs : []
  if (images.some((r) => !/^image\/(png|jpeg|webp)$/.test(r.mime_type) || !r.data))
    throw Error('自定义图片 API 的参考图仅支持 PNG、JPEG 和 WebP。')
  const text = prompt + '\n请按 ' + ratio + ' 画幅构图。'
  const sized = settings.size === 'ratio'
  const headers: Record<string, string> = {}
  if (!settings.noKey && key.trim()) {
    if (protocol === 'gemini') headers['x-goog-api-key'] = key.trim()
    else headers.Authorization = 'Bearer ' + key.trim()
  }
  function json(path: string, body: object) {
    return {
      url: url + path,
      init: {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    }
  }
  if (protocol === 'images') {
    // GPT Image accepts standard raster sizes. Keep the precise framing in the prompt.
    const [w, h] = ratio.split(':').map(Number)
    const size = w === h ? '1024x1024' : w > h ? '1536x1024' : '1024x1536'
    if (!images.length)
      return json('/images/generations', { model, prompt: text, size: sized ? size : undefined })
    const form = new FormData()
    form.set('model', model)
    form.set('prompt', text)
    if (sized) form.set('size', size)
    images.forEach(({ mime_type, data }, i) => {
      const file = new Blob([Buffer.from(data, 'base64')], { type: mime_type })
      form.append(
        images.length === 1 ? 'image' : 'image[]',
        file,
        'reference-' + (i + 1) + '.' + mime_type.slice(6),
      )
    })
    // fetch supplies the multipart boundary.
    return { url: url + '/images/edits', init: { method: 'POST', headers, body: form } }
  }
  if (protocol === 'chat') {
    const parts = images.map((r) => ({
      type: 'image_url',
      image_url: { url: 'data:' + r.mime_type + ';base64,' + r.data },
    }))
    return json('/chat/completions', {
      model,
      messages: [{ role: 'user', content: parts.length ? [{ type: 'text', text }, ...parts] : text }],
      modalities: ['image', 'text'],
      image_config: sized ? { aspect_ratio: ratio } : undefined,
    })
  }
  if (protocol !== 'gemini') throw Error('不支持的图片 API 接口格式。')
  const id = encodeURIComponent(model.replace(/^models\//, ''))
  const parts = images.map(({ mime_type, data }) => ({ inlineData: { mimeType: mime_type, data } }))
  return json('/models/' + id + ':generateContent', {
    contents: [{ role: 'user', parts: [{ text }, ...parts] }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: sized ? { aspectRatio: ratio } : undefined,
    },
  })
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function source(value: unknown) {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (/^(?:data:image\/[\w.+-]+;base64,|https?:\/\/)\S+$/i.test(text)) return text
}

function base64(value: unknown) {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (/^[a-zA-Z0-9+/]+={0,2}$/.test(text)) return text
}

function chatImage(value: unknown, explicit = false) {
  const item = object(value)
  const image = item.image_url ?? item.imageUrl
  const url = explicit || item.type === 'image' || item.type === 'image_url' ? source(item.url) : undefined
  return source(object(image).url) ?? source(image) ?? url ?? base64(item.b64_json)
}

// Chat gateways may wrap the returned image in Markdown. Never download an
// ordinary hyperlink, a URL in explanatory prose, or a provider error message.
function embedded(value: unknown) {
  if (typeof value !== 'string') return
  const text = value.trim()
  return /^data:image\//i.test(text) ? source(text) : source(text.match(/!\[[^\]\n]*\]\(([^\s)]+)\)/)?.[1])
}

// This only extracts candidates. The caller validates bytes and download destinations.
export function parseImageResponse(protocol: CustomImageSettings['protocol'], input: unknown): string {
  const response = object(input)
  if (response.error) throw Error('自定义图片 API 返回错误，请检查模型和接口设置。')
  if (protocol === 'images') {
    for (const value of list(response.data)) {
      const item = object(value)
      const image = base64(item.b64_json) ?? source(item.url)
      if (image) return image
    }
  } else if (protocol === 'chat') {
    for (const choice of list(response.choices)) {
      const message = object(object(choice).message)
      for (const entry of list(message.images)) {
        const image = source(entry) ?? chatImage(entry, true)
        if (image) return image
      }
      for (const part of list(message.content)) {
        const item = object(part)
        const image = item.type === 'text' ? embedded(item.text) : chatImage(item)
        if (image) return image
      }
      const image = embedded(message.content)
      if (image) return image
    }
  } else if (protocol === 'gemini') {
    for (const candidate of list(response.candidates)) {
      for (const part of list(object(object(candidate).content).parts)) {
        const item = object(part)
        if (item.thought === true) continue
        const blob = object(item.inlineData ?? item.inline_data)
        const type = blob.mimeType ?? blob.mime_type
        const data = base64(blob.data)
        if (data && typeof type === 'string' && /^image\/[\w.+-]+$/.test(type))
          return 'data:' + type + ';base64,' + data
      }
    }
  }
  throw Error('自定义图片 API 未返回可用的图片，请检查模型是否支持生图及接口格式。')
}
