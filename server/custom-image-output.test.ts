import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { test, type TestContext } from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import { Agent } from 'undici'
import { readLimitedJson, toImageDataURL } from './custom-image-output.ts'

const signal = new AbortController().signal
const base = 'https://service.example/v1'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const image = 'data:image/png;base64,' + png

test('JSON 按实际 UTF-8 字节限流，拒绝虚假长度和过大声明，错误不回显正文', async () => {
  const json = JSON.stringify({ name: '图' })
  const limit = Buffer.byteLength(json)
  assert.deepEqual(await readLimitedJson(new Response(json), signal, limit), { name: '图' })
  await assert.rejects(readLimitedJson(new Response('secret-api-content'), signal, 100), {
    message: '图片服务未返回有效的 JSON 数据。',
  })
  for (const length of ['1', '300']) {
    let cancelled = false
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(json.slice(0, 4)))
        controller.enqueue(Buffer.from(json.slice(4)))
      },
      cancel() {
        cancelled = true
      },
    })
    const response = new Response(body, { headers: { 'content-length': length } })
    await assert.rejects(readLimitedJson(response, signal, limit - 1), /超过大小限制/)
    assert.ok(cancelled)
  }
})

test('读取中止会取消挂起的流，已取消任务不再解析图片', async () => {
  const controller = new AbortController()
  let cancelled = false
  const pending = new Response(
    new ReadableStream({
      cancel() {
        cancelled = true
      },
    }),
  )
  const reading = readLimitedJson(pending, controller.signal, 256)
  controller.abort()
  await assert.rejects(reading, { name: 'AbortError' })
  assert.ok(cancelled)
  await assert.rejects(toImageDataURL(png, base, controller.signal), { name: 'AbortError' })
})

test('裸 base64 和 data URL 根据图片字节返回 PNG、JPEG 或 WebP，拒绝伪造格式与截断数据', async () => {
  const canvas = createCanvas(2, 2)
  for (const url of [image, canvas.toDataURL('image/jpeg'), canvas.toDataURL('image/webp')]) {
    const data = url.split(',')[1]
    assert.equal(await toImageDataURL(data, base, signal), url)
    assert.equal(await toImageDataURL(url, base, signal), url)
    await assert.rejects(toImageDataURL(data.slice(0, -8), base, signal), /无效|不完整/)
  }
  for (const invalid of [
    image.replace('image/png', 'image/jpeg'),
    image.replace('image/png', 'image/svg+xml'),
    Buffer.from('<svg>secret</svg>').toString('base64'),
    Buffer.from('ffd8ffda' + '00'.repeat(30) + 'ffd9', 'hex').toString('base64'),
    png + '!',
  ])
    await assert.rejects(toImageDataURL(invalid, base, signal), /格式|无效/)
  await assert.rejects(toImageDataURL('A'.repeat(45 * 1024 * 1024), base, signal), /32 MB/)
})

// Stub both resolution and transport. No test makes a network request.
function network(t: TestContext) {
  const state = {
    answers: [{ address: '93.184.216.34', family: 4 }],
    response: () => new Response(Buffer.from(png, 'base64')),
  }
  const lookup = t.mock.method(dns, 'lookup', async () => state.answers)
  const fetch = t.mock.method(globalThis, 'fetch', async () => state.response())
  return { state, lookup, fetch }
}

test('CDN 使用独立连接且不带鉴权，不跟随重定向，允许同源本机 HTTP 图片', async (t) => {
  const { state, lookup, fetch } = network(t)
  const cdn = 'https://cdn.example/output.png?signature=private'
  assert.equal(await toImageDataURL(cdn, base, signal), image)
  assert.equal(lookup.mock.callCount(), 1)
  assert.deepEqual(lookup.mock.calls[0].arguments, ['cdn.example', { all: true }])
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(url, cdn)
  assert.equal(init?.credentials, 'omit')
  assert.equal(init?.redirect, 'error')
  assert.equal(init?.headers, undefined)
  assert.ok(init && 'dispatcher' in init && init.dispatcher instanceof Agent)
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const origin = 'http://' + host + ':9001'
    assert.equal(await toImageDataURL(origin + '/pic', origin + '/v1', signal), image)
    await assert.rejects(toImageDataURL(origin + '/pic', 'http://' + host + ':9002', signal), /地址/)
  }
  assert.equal(lookup.mock.callCount(), 1)
  state.response = () => new Response('private', { status: 302, headers: { Location: 'http://localhost/' } })
  await assert.rejects(toImageDataURL(cdn, base, signal), /图片下载失败/)
  assert.equal(fetch.mock.callCount(), 5)
  state.response = () => new Response('', { headers: { 'content-length': String(33 * 1024 * 1024) } })
  await assert.rejects(toImageDataURL(cdn, base, signal), /超过大小限制/)
  state.response = () => {
    throw Error(cdn)
  }
  await assert.rejects(
    toImageDataURL(cdn, base, signal),
    (error: Error) => !/cdn\.example|private/.test(error.message),
  )
})

test('拒绝跨源本机、内网、元数据和混合 DNS 结果，失败时不发起下载', async (t) => {
  const { state, fetch } = network(t)
  for (const url of [
    'http://cdn.example/x',
    'https://name:secret@cdn.example/x',
    'https://127.1/x',
    'https://[::1]/x',
    'https://[::ffff:192.168.1.1]/x',
    'https://0.0.0.0/x',
    'https://10.0.0.1/x',
    'https://172.31.0.1/x',
    'https://192.168.0.1/x',
    'https://169.254.169.254/x',
    'https://168.63.129.16/x',
    'https://100.100.100.200/x',
    'https://metadata.google.internal/x',
    'https://[fd00:ec2::254]/x',
    'https://[fe80::1]/x',
  ])
    await assert.rejects(toImageDataURL(url, base, signal), /地址/)
  state.answers.push({ address: '10.1.2.3', family: 4 })
  await assert.rejects(toImageDataURL('https://cdn.example/file', base, signal), /地址/)
  state.answers = [{ address: '::ffff:127.0.0.1', family: 6 }]
  await assert.rejects(toImageDataURL('https://service.example/file', base, signal), /地址/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('域名解析仍在进行时可以停止图片下载', async (t) => {
  t.mock.method(dns, 'lookup', () => new Promise(() => {}))
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response())
  const controller = new AbortController()
  const pending = toImageDataURL('https://cdn.example/picture', base, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 0)
})
