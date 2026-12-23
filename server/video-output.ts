import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { videoSettings, type CustomVideoSettings } from '../src/customVideo.ts'
import {
  decodeInlineImage,
  downloadMedia,
  publicMediaHost,
  readLimitedJson,
  readBytes,
  OutputError,
  type MediaGet,
} from './custom-image-output.ts'
import { modelFetch } from './model-transport.ts'

const videoLimit = 150 * 1024 * 1024
const validators = new Map<string, string>()

export function clearVideoDownload(cachePath: string) {
  validators.delete(cachePath)
  for (const suffix of ['.part.json', '.part']) {
    // A locked cache file should not invalidate an already completed download.
    try {
      rmSync(cachePath + suffix, { force: true })
    } catch {}
  }
}

// Output URLs often lack an extension, and storage servers may use
// application/octet-stream. Inspect the ISO BMFF brand or EBML DocType.
function videoType(bytes: Buffer) {
  if (
    bytes.length >= 32 &&
    bytes.toString('latin1', 4, 8) === 'ftyp' &&
    bytes.readUInt32BE(0) >= 16 &&
    bytes.readUInt32BE(0) <= bytes.length &&
    /^(isom|iso[2-9]|mp4[12]|avc1|M4V |hvc1|hev1|dash)$/.test(bytes.toString('latin1', 8, 12))
  )
    return 'video/mp4'
  if (
    bytes.length >= 24 &&
    bytes.readUInt32BE(0) === 0x1a45dfa3 &&
    bytes.subarray(4, 4096).includes(Buffer.from('4282847765626d', 'hex'))
  )
    return 'video/webm'
  throw Error('视频文件格式无效或不完整，仅支持 MP4 和 WebM。')
}

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')

function strongTag(response: Response) {
  const tag = response.headers.get('etag')
  const encoding = response.headers.get('content-encoding')
  if (encoding && encoding.toLowerCase() !== 'identity') return
  return tag && /^"[\x21\x23-\x7E]{1,512}"$/.test(tag) ? tag : undefined
}

async function cachedPrefix(file: string, source: string) {
  try {
    if ((await stat(file + '.part.json')).size > 1024) return
    const info = JSON.parse(await readFile(file + '.part.json', 'utf8'))
    const size = (await stat(file + '.part')).size
    if (
      info.source !== source ||
      !Number.isSafeInteger(info.total) ||
      info.total > videoLimit ||
      !size ||
      size >= info.total
    )
      return
    const bytes = await readFile(file + '.part')
    if (bytes.length === size && digest(bytes) === info.digest)
      return { bytes, tag: info.tag as string, total: info.total as number }
  } catch {
    // A missing or torn checkpoint can only cause a fresh full download.
  }
}

async function readVideo(get: MediaGet, url: URL, signal: AbortSignal, file: string) {
  // A task may issue fresh query signatures. Bind its cache to the same CDN
  // object and strong validator without writing the link or raw tag to disk.
  const signing =
    /^(sig(nature)?|token|expires|policy|key-pair-id|x-(amz|goog)-(date|credential|expires|signature|security-token))$/i
  const query = [...url.searchParams].filter(([name]) => !signing.test(name))
  const source = digest(JSON.stringify([url.origin, url.pathname, query]))
  const saved = await cachedPrefix(file, source)
  let response: Response | undefined
  let resume: typeof saved
  if (saved) {
    let tag = validators.get(file)
    if (!tag || digest(tag) !== saved.tag) {
      // After a process restart recover the opaque validator from the CDN.
      response = await get('probe')
      if (response.status !== 200) {
        tag = response.status === 206 ? strongTag(response) : undefined
        await response.body?.cancel().catch(() => {})
        response = undefined
      }
    }
    if (!response && tag && digest(tag) === saved.tag) {
      const offset = saved.bytes.length
      response = await get({ offset, etag: tag })
      const range = response.headers.get('content-range')
      const length = response.headers.get('content-length')
      if (
        response.status === 206 &&
        strongTag(response) === tag &&
        range === 'bytes ' + offset + '-' + (saved.total - 1) + '/' + saved.total &&
        (length === null || Number(length) === saved.total - offset)
      ) {
        resume = saved
      } else if (response.status !== 200) {
        await response.body?.cancel().catch(() => {})
        response = undefined
      }
    }
  }
  response ??= await get()
  if (!resume) {
    clearVideoDownload(file)
    if (response.status !== 200 || response.headers.has('content-range')) {
      await response.body?.cancel().catch(() => {})
      throw new OutputError('视频下载未返回完整文件。')
    }
  }
  const prefix = resume?.bytes ?? Buffer.alloc(0)
  const total = resume?.total ?? Number(response.headers.get('content-length'))
  const tag = strongTag(response)
  if (!tag || !Number.isSafeInteger(total) || total < 1 || total > videoLimit)
    return readBytes(response, signal, videoLimit, '视频')

  // Checkpoint in batches and on disconnect. A corrupted/truncated local
  // file is never appended to. Cache failures do not fail a good download.
  const hash = createHash('sha256').update(prefix)
  let offset = prefix.length
  let queued = 0
  let chunks: Uint8Array[] = []
  let enabled = true
  const checkpoint = async () => {
    if (!enabled || !queued || offset + queued >= total) return
    const chunk = Buffer.concat(chunks, queued)
    chunks = []
    queued = 0
    if (!offset && chunk.toString('latin1', 4, 8) !== 'ftyp' && chunk.toString('hex', 0, 4) !== '1a45dfa3') {
      enabled = false
      return
    }
    try {
      await writeFile(file + '.part', chunk, { flag: offset ? 'a' : 'wx', mode: 0o600 })
      offset += chunk.length
      const info = { source, total, tag: digest(tag), digest: hash.update(chunk).copy().digest('hex') }
      await writeFile(file + '.part.json', JSON.stringify(info), { mode: 0o600 })
      if (validators.size >= 128) validators.clear()
      validators.set(file, tag)
    } catch {
      enabled = false
      clearVideoDownload(file)
    }
  }
  try {
    const tail = await readBytes(response, signal, total - prefix.length, '视频', async (chunk) => {
      if (!enabled) return
      chunks.push(chunk)
      queued += chunk.length
      if (queued >= 4 * 1024 * 1024) await checkpoint()
    })
    if (tail.length + prefix.length !== total) throw new OutputError('视频下载中断，请继续下载原任务。')
    return prefix.length ? Buffer.concat([prefix, tail], total) : tail
  } catch (error) {
    await checkpoint()
    throw error
  }
}

export async function downloadVideo(
  url: string,
  baseUrl: string,
  signal: AbortSignal,
  cachePath?: string,
): Promise<string> {
  const bytes = await downloadMedia(
    url,
    baseUrl,
    signal,
    videoLimit,
    '视频',
    cachePath ? (get) => readVideo(get, new URL(url), signal, cachePath) : undefined,
  )
  return 'data:' + videoType(bytes) + ';base64,' + bytes.toString('base64')
}

function frameUrl(raw: unknown, key: string) {
  const reply = raw as { error?: unknown; url?: unknown; data?: { url?: unknown } } | null
  const value = reply?.url ?? reply?.data?.url
  const invalid = Error('首帧上传未返回有效的 HTTPS 图片链接。')
  if (
    reply?.error ||
    typeof value !== 'string' ||
    value.length > 16384 ||
    !/^https:\/\/[^\s\\#]+$/i.test(value) ||
    !URL.canParse(value)
  )
    throw invalid
  const url = new URL(value)
  if (url.username || url.password || !publicMediaHost(url)) throw invalid
  // Inspect reflected credentials without rewriting the signed CDN URL.
  if (key) {
    let decoded = value
    for (let i = 0; i < 3; i++) {
      if (decoded.includes(key)) throw invalid
      if (!/%[0-9a-f]{2}/i.test(decoded)) return value
      try {
        decoded = decodeURIComponent(decoded)
      } catch {
        throw invalid
      }
    }
    if (decoded.includes(key) || /%[0-9a-f]{2}/i.test(decoded)) throw invalid
  }
  return value
}

export async function uploadVideoFrame(
  settings: CustomVideoSettings,
  key: string,
  frame: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  // Reuse the same strict relative-path validation as the settings dialog.
  const { url, uploadPath, noKey } = videoSettings(settings)
  if (!uploadPath) throw Error('请启用图生视频并填写首帧上传路径。')
  const target = new URL(url + uploadPath)
  if (!target.href.startsWith(url + '/')) throw Error('首帧上传路径必须位于视频 API 基础地址下。')
  if (!/^data:image\/(png|jpeg|webp);base64,/i.test(frame))
    throw Error('首帧需使用本地 PNG、JPEG 或 WebP 图片。')
  const { type, bytes } = decodeInlineImage(frame)
  const headers: Record<string, string> = { 'Content-Type': type }
  if (!noKey) {
    if (!key || /[^\x21-\x7e]/.test(key)) throw Error('请检查视频 API Key。')
    headers.Authorization = 'Bearer ' + key
  }
  let response: Response
  try {
    response = await modelFetch(
      target.href,
      { method: 'POST', headers, credentials: 'omit', body: bytes },
      signal,
    )
  } catch {
    signal.throwIfAborted()
    throw Error('无法连接首帧上传接口，请检查地址和网络。上传接口不能跳转。')
  }
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => {})
    throw Error('首帧上传失败（' + response.status + '），请检查上传路径和访问权限。')
  }
  return frameUrl(await readLimitedJson(response, signal, 1024 * 1024, '视频'), key)
}
