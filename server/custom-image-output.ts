import dns from 'node:dns/promises'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { aborted } from 'node:util'
import { Agent } from 'undici'

const imageLimit = 32 * 1024 * 1024
export class OutputError extends Error {}
type MediaLabel = '图片' | '视频'

export async function readBytes(
  response: Response,
  signal: AbortSignal,
  limit: number,
  label: MediaLabel,
  onChunk?: (chunk: Uint8Array) => Promise<void>,
) {
  const reader = response.body?.getReader()
  if (!reader) throw new OutputError(label + '服务返回了空响应。')
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    signal.throwIfAborted()
    if (!Number.isSafeInteger(limit) || limit < 1 || Number(response.headers.get('content-length')) > limit)
      throw new OutputError(label + '服务响应超过大小限制。')
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new OutputError(label + '服务响应超过大小限制。')
      if (onChunk) await onChunk(value)
      chunks.push(value)
    }
    return Buffer.concat(chunks, size)
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export async function readLimitedJson(
  response: Response,
  signal: AbortSignal,
  limit: number,
  label: MediaLabel = '图片',
): Promise<unknown> {
  try {
    const bytes = await readBytes(response, signal, limit, label)
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof OutputError) throw error
    throw Error(label + '服务未返回有效的 JSON 数据。')
  }
}

// Public IPv4 only. Exclude private, carrier NAT, link-local, documentation,
// benchmarking, multicast, reserved networks and Azure's virtual host endpoint.
const blocked = new BlockList()
for (const [prefix, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(prefix, bits)
blocked.addAddress('168.63.129.16')
// Restrict IPv6 to global unicast, excluding special-use, 6to4 and examples.
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
blocked.addSubnet('2001::', 23, 'ipv6')
blocked.addSubnet('2001:db8::', 32, 'ipv6')
blocked.addSubnet('2002::', 16, 'ipv6')
blocked.addSubnet('3fff::', 20, 'ipv6')

function publicAddress(address: string) {
  if (isIP(address) === 4) return !blocked.check(address)
  return isIP(address) === 6 && global6.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
}

// Syntactic filter only. Downloads also check every DNS result below.
export function publicMediaHost(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  return isIP(host)
    ? publicAddress(host)
    : host.includes('.') && !/(?:^|\.)(?:internal|local|localhost|home\.arpa)\.?$/i.test(host)
}

// The video reader can request a single range on this exact, DNS-pinned URL.
// Never accept arbitrary headers, credentials, redirect targets or methods.
export type MediaGet = (range?: 'probe' | { offset: number; etag: string }) => Promise<Response>
type VideoReader = (get: MediaGet) => Promise<Buffer>

async function download(
  raw: string,
  baseUrl: string,
  signal: AbortSignal,
  limit: number,
  label: MediaLabel,
  videoReader?: VideoReader,
) {
  const denied = new OutputError(label + '地址不可用，请使用公网 HTTPS 或与本机 API 同源的地址。')
  if (raw.length > 16384 || !/^https?:\/\//i.test(raw) || /[\s\\]/.test(raw)) throw denied
  const url = new URL(raw)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const local = ['localhost', '127.0.0.1', '::1'].includes(host)
  if (
    url.username ||
    url.password ||
    (local ? url.origin !== new URL(baseUrl).origin : url.protocol !== 'https:' || !publicMediaHost(url))
  )
    throw denied

  // Resolve once. The connector receives only these exact addresses, while
  // TLS and Host still use the signed CDN URL's hostname.
  const family = isIP(host)
  let addresses = [{ address: host, family }]
  if (host === 'localhost')
    addresses = [
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]
  else if (!family) {
    const pending = dns.lookup(host, { all: true })
    const results = await Promise.race([pending, aborted(signal, pending)])
    signal.throwIfAborted()
    if (!results?.length) throw denied
    addresses = results
  }
  if (!local && !addresses.every(({ address }) => publicAddress(address))) throw denied
  const lookup: LookupFunction = (_, options, callback) => {
    if (options.all) callback(null, addresses)
    else callback(null, addresses[0].address, addresses[0].family)
  }
  const dispatcher = new Agent({
    connect: { lookup, rejectUnauthorized: true },
    headersTimeout: 0,
    bodyTimeout: 0,
  })
  try {
    const options = { dispatcher, signal, redirect: 'error' as const, credentials: 'omit' as const }
    const get: MediaGet = async (range) => {
      const headers: Record<string, string> = { 'Accept-Encoding': 'identity' }
      if (range === 'probe') headers.Range = 'bytes=0-0'
      else if (range) {
        headers.Range = 'bytes=' + range.offset + '-'
        headers['If-Range'] = range.etag
      }
      const response = await fetch(url.href, videoReader ? { ...options, headers } : options)
      const rejectedRange = range && [400, 412, 416, 501].includes(response.status)
      if ((!response.ok && !rejectedRange) || response.redirected) {
        void response.body?.cancel().catch(() => {})
        throw new OutputError(label + '下载失败，请检查临时链接是否有效。')
      }
      return response
    }
    if (videoReader) return await videoReader(get)
    return await readBytes(await get(), signal, limit, label)
  } finally {
    await dispatcher.destroy()
  }
}

// No caller-supplied request options. Signed output links must never inherit
// the model service's authorization, cookies, redirects or proxy dispatcher.
export async function downloadMedia(
  raw: string,
  baseUrl: string,
  signal: AbortSignal,
  limit: number,
  label: MediaLabel,
  videoReader?: VideoReader,
) {
  signal.throwIfAborted()
  try {
    return await download(raw, baseUrl, signal, limit, label, videoReader)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof OutputError) throw error
    throw Error('无法读取' + label + '，请检查地址、证书或返回格式。')
  }
}

// Require a frame with dimensions and a scan, not only SOI/EOI markers.
function jpeg(bytes: Buffer) {
  if (
    bytes.length < 24 ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    return false
  let frame = false
  for (let i = 2; i + 4 < bytes.length && bytes[i] === 0xff;) {
    const marker = bytes[++i]
    if (marker === 0xff) continue
    const size = bytes.readUInt16BE(++i)
    if (size < 2 || i + size >= bytes.length - 2) return false
    if (marker === 0xda) return frame && size >= 8
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      frame = size >= 11 && bytes.readUInt16BE(i + 3) > 0 && bytes.readUInt16BE(i + 5) > 0
    i += size
  }
  return false
}

function imageType(bytes: Buffer) {
  const n = bytes.length
  if (
    n >= 57 &&
    bytes.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452' &&
    bytes.readUInt32BE(16) &&
    bytes.readUInt32BE(20) &&
    bytes.includes('IDAT') &&
    bytes.toString('hex', n - 12) === '0000000049454e44ae426082'
  )
    return 'image/png'
  if (jpeg(bytes)) return 'image/jpeg'
  if (
    n >= 26 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.readUInt32LE(4) === n - 8 &&
    bytes.toString('latin1', 8, 12) === 'WEBP' &&
    bytes.readUInt32LE(16) <= n - 20
  ) {
    const codec = bytes.toString('latin1', 12, 16)
    if (codec === 'VP8L' && bytes[20] === 0x2f) return 'image/webp'
    if (codec === 'VP8 ' && n >= 30 && bytes.toString('hex', 23, 26) === '9d012a') return 'image/webp'
    if (
      codec === 'VP8X' &&
      bytes.readUInt32LE(16) === 10 &&
      (bytes.includes('VP8 ', 30) || bytes.includes('VP8L', 30))
    )
      return 'image/webp'
  }
  throw new OutputError('图片数据无效或不完整，仅支持 PNG、JPEG 和 WebP。')
}

export function decodeInlineImage(value: string) {
  const prefix = /^data:(image\/(?:png|jpe?g|webp));base64,/i.exec(value)
  const data = prefix ? value.slice(prefix[0].length) : value
  if (data.length > 4 * Math.ceil(imageLimit / 3)) throw new OutputError('图片超过 32 MB。')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > imageLimit) throw new OutputError('图片超过 32 MB。')
  const encoded = bytes.toString('base64')
  if (data !== encoded && data !== encoded.replace(/={1,2}$/, '')) throw new OutputError('图片编码无效。')
  const type = imageType(bytes)
  if (prefix && prefix[1].toLowerCase().replace('image/jpg', 'image/jpeg') !== type)
    throw new OutputError('图片声明的格式与实际数据不符。')
  return { type, bytes, encoded }
}

export async function toImageDataURL(raw: string, baseUrl: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const value = raw.trim()
  if (/^https?:\/\//i.test(value)) {
    const bytes = await downloadMedia(value, baseUrl, signal, imageLimit, '图片')
    return 'data:' + imageType(bytes) + ';base64,' + bytes.toString('base64')
  }
  const { type, encoded } = decodeInlineImage(value)
  return 'data:' + type + ';base64,' + encoded
}
