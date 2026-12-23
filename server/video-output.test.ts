import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { test, type TestContext } from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import { Agent } from 'undici'
import type { CustomVideoSettings } from '../src/customVideo.ts'
import { downloadVideo, uploadVideoFrame } from './video-output.ts'

const signal = new AbortController().signal
const settings: CustomVideoSettings = {
  protocol: 'evolink',
  url: 'https://studio.example/gateway/v1',
  uploadPath: '/images/references',
  model: 'studio/test-video',
  mode: 'image',
  resolution: '720p',
  audio: false,
}
const key = 'mock-private/key+1'
const frameUrl = 'https://cdn.example/first.png?signature=a%2Bb%3D'
const output = 'https://cdn.example/movie?token=private-link'
const frame = createCanvas(2, 2)
const png = frame.toDataURL('image/png')
// ISO BMFF ftyp and the EBML header produced by webm-muxer.
const mp4 = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex')
const webm = Buffer.from(
  '1a45dfa31000001f4286810142f7810142f2810442f381084282847765626d4287810242858102',
  'hex',
)

// Even a failed assertion cannot trigger external DNS or HTTP requests.
function network(t: TestContext) {
  const state = {
    answers: [{ address: '93.184.216.34', family: 4 }],
    reply: () => new Response(mp4),
  }
  const lookup = t.mock.method(dns, 'lookup', async () => state.answers)
  const fetch = t.mock.method(globalThis, 'fetch', async () => state.reply())
  return { state, lookup, fetch }
}

test('视频下载按文件头返回 MP4 和 WebM，公网 CDN 独立连接且不携带密钥', async (t) => {
  const { state, lookup, fetch } = network(t)
  assert.equal(
    await downloadVideo(output, settings.url, signal),
    'data:video/mp4;base64,' + mp4.toString('base64'),
  )
  assert.deepEqual(lookup.mock.calls[0].arguments, ['cdn.example', { all: true }])
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, output)
  assert.equal(options?.headers, undefined)
  assert.equal(options?.credentials, 'omit')
  assert.equal(options?.redirect, 'error')
  assert.ok(options && 'dispatcher' in options && options.dispatcher instanceof Agent)
  state.reply = () => new Response(webm, { headers: { 'content-type': 'application/octet-stream' } })
  const base = 'http://localhost:8300'
  assert.equal(
    await downloadVideo(base + '/clip', base + '/v1', signal),
    'data:video/webm;base64,' + webm.toString('base64'),
  )
  assert.equal(lookup.mock.callCount(), 1)
})

test('拒绝非同源本机视频、内网 DNS 结果及跳转，下载错误不回显签名链接', async (t) => {
  const { state, fetch } = network(t)
  for (const url of [
    'http://localhost:8301/a',
    'https://169.254.169.254/x',
    'https://[::1]/clip',
    'file:///clip.mp4',
  ])
    await assert.rejects(downloadVideo(url, 'http://localhost:8300/v1', signal), /地址/)
  state.answers.push({ address: '10.1.1.1', family: 4 })
  await assert.rejects(downloadVideo(output, settings.url, signal), /地址/)
  assert.equal(fetch.mock.callCount(), 0)
  state.answers.pop()
  state.reply = () =>
    new Response('private', { status: 302, headers: { location: 'http://localhost:8300/' } })
  await assert.rejects(downloadVideo(output, settings.url, signal), /视频下载失败/)
  assert.equal(fetch.mock.callCount(), 1)
  state.reply = () => {
    throw Error(output)
  }
  await assert.rejects(
    downloadVideo(output, settings.url, signal),
    (e: Error) => !/private|cdn\.example/.test(e.message),
  )
})

test('拒绝伪造的 Content-Type、损坏文件和超过 150 MiB 的响应，取消后不请求', async (t) => {
  const { state, fetch } = network(t)
  for (const body of [
    Buffer.from('<html>private</html>'),
    mp4.subarray(0, 14),
    Buffer.from(webm.toString('hex').replace('7765626d', '61626364'), 'hex'),
  ]) {
    state.reply = () => new Response(body, { headers: { 'content-type': 'video/mp4' } })
    await assert.rejects(downloadVideo(output, settings.url, signal), /MP4.*WebM/)
  }
  state.reply = () => new Response(mp4, { headers: { 'content-length': String(150 * 1024 * 1024 + 1) } })
  await assert.rejects(downloadVideo(output, settings.url, signal), /超过大小限制/)
  await assert.rejects(downloadVideo(output, settings.url, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 4)
})

test('二进制首帧只传至视频 API 路径下，支持两种上传回复，无密钥模式省略授权头', async (t) => {
  const { state, lookup, fetch } = network(t)
  state.reply = () => Response.json({ data: { url: frameUrl } })
  for (const type of ['image/png', 'image/jpeg', 'image/webp'] as const) {
    const data = frame.toDataURL(type)
    assert.equal(await uploadVideoFrame(settings, key, data, signal), frameUrl)
    const [url, init] = fetch.mock.calls.at(-1)!.arguments
    assert.equal(url, settings.url + settings.uploadPath)
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    assert.deepEqual(init?.headers, { 'Content-Type': type, Authorization: 'Bearer ' + key })
    assert.deepEqual(init?.body, Buffer.from(data.split(',')[1], 'base64'))
  }
  state.reply = () => Response.json({ url: frameUrl })
  assert.equal(await uploadVideoFrame({ ...settings, noKey: true }, key, png, signal), frameUrl)
  assert.deepEqual(fetch.mock.calls.at(-1)!.arguments[1]?.headers, { 'Content-Type': 'image/png' })
  assert.equal(fetch.mock.callCount(), 4)
  assert.equal(lookup.mock.callCount(), 0)
})

test('缺少上传路径、越界路径、错误输入类型或已取消时均不会上传', async (t) => {
  const { fetch } = network(t)
  for (const uploadPath of [
    undefined,
    'files',
    '//other.example/path',
    '/../upload',
    '/a/%2e%2e/upload',
    '/a\\b',
    '/a?key=x',
    '/videos/generations',
  ])
    await assert.rejects(uploadVideoFrame({ ...settings, uploadPath }, key, png, signal), /上传路径/)
  for (const data of [frameUrl, png.split(',')[1], png.replace('png', 'jpeg'), 'data:image/png;base64,AAAA'])
    await assert.rejects(uploadVideoFrame(settings, key, data, signal), /首帧|图片/)
  await assert.rejects(uploadVideoFrame({ ...settings, mode: 'text' }, key, png, signal), /首帧/)
  await assert.rejects(uploadVideoFrame(settings, key, png, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 0)
})

test('上传失败不重试，拒绝带凭据、回显密钥或非 HTTPS 的首帧地址', async (t) => {
  const { state, fetch } = network(t)
  state.reply = () => new Response(key, { status: 307, headers: { location: output } })
  await assert.rejects(uploadVideoFrame(settings, key, png, signal), /上传失败/)
  assert.equal(fetch.mock.callCount(), 1)
  for (const url of [
    'http://cdn.example/photo',
    'https://user:pass@cdn.example/x',
    'https://127.0.0.1/pic',
    frameUrl + '&key=' + key,
    frameUrl + '&key=' + encodeURIComponent(key),
    frameUrl + '&key=' + encodeURIComponent(encodeURIComponent(key)),
  ]) {
    state.reply = () => Response.json({ url })
    await assert.rejects(uploadVideoFrame(settings, key, png, signal), {
      message: '首帧上传未返回有效的 HTTPS 图片链接。',
    })
  }
  state.reply = () => new Response(key, { headers: { 'content-length': String(1024 * 1024 + 1) } })
  await assert.rejects(uploadVideoFrame(settings, key, png, signal), /超过大小限制/)
})
