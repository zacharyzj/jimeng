import type { Reference } from './types.ts'

const maxCharacters = 1_000_000
const media = new Map([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp'],
  ['mp4', 'video/mp4'],
  ['webm', 'video/webm'],
  ['mov', 'video/quicktime'],
])

function extension(file: File) {
  if (!file.size) throw new Error(`${file.name} 是空文件。`)
  if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} 超过单个文件 20 MB 的限制。`)
  return file.name.split('.').pop()!.toLowerCase()
}

export function readDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('无法读取文件，请检查文件是否可用。'))
    reader.readAsDataURL(blob)
  })
}

function decodeText(data: ArrayBuffer) {
  const [a, b] = new Uint8Array(data)
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(data)
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(data)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    // Older Windows text editors default to the local code page.
    return new TextDecoder('gb18030').decode(data)
  }
}

async function pdfText(data: ArrayBuffer) {
  const [pdf, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  pdf.GlobalWorkerOptions.workerSrc = worker.default
  const root = import.meta.env.DEV ? '/node_modules/pdfjs-dist/cmaps/' : '/cmaps/'
  const task = pdf.getDocument({
    data,
    cMapUrl: new URL(root, location.origin).href,
    cMapPacked: true,
    useWorkerFetch: true,
    useWasm: false,
    useSystemFonts: true,
  })
  try {
    const doc = await task.promise
    let text = ''
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      for (const item of content.items) {
        if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '')
      }
      text += '\n'
      page.cleanup()
      if (text.length > maxCharacters && text.trim().length > maxCharacters) break
    }
    return text
  } finally {
    await task.destroy()
  }
}

export async function readScript(file: File): Promise<string> {
  const ext = extension(file)
  const data = await file.arrayBuffer()
  let text: string
  if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
    text = decodeText(data)
  } else if (ext === 'docx') {
    const mammoth = await import('mammoth')
    text = await mammoth
      .extractRawText({ arrayBuffer: data })
      .then((result) => result.value)
      .catch(() => {
        throw new Error('无法解析 DOCX，请检查文档是否损坏或加密。')
      })
  } else if (ext === 'pdf') {
    text = await pdfText(data).catch(() => {
      throw new Error('无法解析 PDF，请检查文档是否损坏或加密。')
    })
  } else {
    throw new Error('剧本格式需为 TXT、Markdown、DOCX 或 PDF。')
  }
  text = text.replace(/\r\n?/g, '\n').trim()
  if (!text || text.includes('\0')) throw new Error('没有读到可用文字，扫描件请先识别为文本。')
  if (text.length > maxCharacters) throw new Error('剧本文字不能超过 100 万字。')
  return text
}

export async function readReference(file: File): Promise<Reference> {
  const mime = media.get(extension(file))
  if (!mime) return { name: file.name, type: 'text', data: await readScript(file) }
  // File.type can be empty on Windows, in particular for MOV and WebM.
  const data = await readDataURL(file.slice(0, file.size, mime))
  return { name: file.name, type: mime.startsWith('image/') ? 'image' : 'video', data }
}
