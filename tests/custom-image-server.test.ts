import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { test, type TestContext } from 'node:test'
import { Agent, fetch } from 'undici'

const host = '127.0.0.1'
const model = 'studio/image-v1'
const key = 'mock-private-key'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const picture = 'data:image/png;base64,' + png
const job = { provider: 'custom', prompt: '林晚走到窗边', ratio: '9:16' }

async function listen(server: Server) {
  server.listen(0, host)
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return address.port
}

async function endpoint(t: TestContext) {
  const calls: { method?: string; path?: string; authorization?: string; body: string }[] = []
  const result = { status: 200, location: '', data: { b64_json: png } as { b64_json?: string; url?: string } }
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) body += part
    calls.push({ method: req.method, path: req.url, authorization: req.headers.authorization, body })
    if (req.url === '/output.png?signature=mock-private-link') {
      res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(png, 'base64'))
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/images/references') {
      res.end(JSON.stringify({ url: 'https://cdn.example.org/ref.png' }))
      return
    }
    if (req.url === '/v1/models') {
      const data = [{ id: model, owned_by: 'mock-private-owner' }, { id: model }, { id: key }]
      res.end(JSON.stringify({ data, proxy: 'mock-private-proxy' }))
      return
    }
    if (req.url !== '/v1/images/generations') return res.writeHead(404).end()
    if (result.location) res.setHeader('Location', result.location)
    res.statusCode = result.status
    res.end(
      JSON.stringify(
        result.status === 200
          ? { data: [result.data] }
          : { error: { message: 'mock-private-upstream ' + req.headers.authorization } },
      ),
    )
  })
  const port = await listen(server)
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  })
  return { origin: 'http://' + host + ':' + port, calls, result }
}

async function studio(t: TestContext, allowed: string[]) {
  const probe = createServer()
  const port = await listen(probe)
  probe.close()
  await once(probe, 'close')
  const origin = 'http://' + host + ':' + port
  // Status also probes ComfyUI. Only the two disposable HTTP servers below may
  // receive requests, even when the developer has local model services running.
  const guard = [
    'const allowed = ' + JSON.stringify(allowed),
    'const send = globalThis.fetch',
    'globalThis.fetch = async (url, init) => {',
    '  if (!allowed.includes(new URL(url).origin)) throw Error("Outside test endpoints")',
    '  return send(url, init)',
    '}',
  ].join('\n')
  const child = spawn(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(guard), 'server/index.ts'],
    {
      cwd: new URL('../', import.meta.url),
      windowsHide: true,
      env: { PORT: String(port), PATH: '', SystemRoot: process.env.SystemRoot },
    },
  )
  const stopped = once(child, 'close')
  const client = new Agent()
  t.after(async () => {
    await client.destroy()
    child.kill()
    await stopped
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  await Promise.race([
    once(child.stdout, 'data'),
    stopped.then(() => {
      throw Error('测试服务启动失败 ' + stderr)
    }),
  ])
  return async (path: string, data: unknown = {}, expected = 200) => {
    const response = await fetch(origin + path, {
      dispatcher: client,
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    const text = await response.text()
    assert.doesNotMatch(text, /mock-private|customImageKey|authorization|proxy_url/i)
    assert.equal(response.status, expected, path + ' ' + text.slice(0, 150))
    const result = JSON.parse(text)
    if (expected !== 200) assert.ok(result.error)
    return expected === 200 ? result.value : result.error
  }
}

test('自定义生图服务仅向已配置的图片接口授权，连接测试不生图，失败不重试', { timeout: 30_000 }, async (t) => {
  const first = await endpoint(t)
  const other = await endpoint(t)
  const post = await studio(t, [first.origin, other.origin])
  const settings = { protocol: 'images', url: first.origin + '/v1', model, size: 'ratio', references: false }
  const changed = { ...settings, url: other.origin + '/v1' }
  const config = {
    customImage: { ...settings, url: settings.url + '/images/generations', proxy_url: 'mock-private-proxy' },
    customImageKey: key,
  }

  // Discovery uses the unsaved form and discards provider metadata and any
  // apparent model ID containing the supplied key.
  const models = { models: [model], count: 1, matched: true }
  assert.deepEqual(await post('/api/test-image-api', config), models)
  assert.deepEqual(first.calls, [
    { method: 'GET', path: '/v1/models', authorization: 'Bearer ' + key, body: '' },
  ])
  assert.equal((await post('/api/status')).media.customImage.hasKey, false)
  await post('/api/image', job, 400)
  assert.equal(first.calls.length, 1)

  const saved = await post('/api/config', config)
  for (const status of [saved, await post('/api/status')]) {
    assert.deepEqual(status.media.customImage.settings, settings)
    assert.equal(status.media.customImage.ready, true)
    assert.equal(status.media.customImage.hasKey, true)
    assert.ok(!Object.hasOwn(status.models, 'customImage'))
  }
  await post(
    '/api/config',
    { customImage: { ...settings, url: settings.url + '?key=mock-private-query' } },
    400,
  )
  assert.deepEqual(await post('/api/test-image-api', { customImage: settings }), models)
  assert.equal(first.calls.length, 2)
  await post('/api/test-image-api', { customImage: changed }, 400)
  assert.equal(other.calls.length, 0)

  // An individual job may not replace the saved destination or credential.
  assert.equal(
    await post('/api/image', { ...job, customImage: changed, customImageKey: 'mock-private-override' }),
    picture,
  )
  const generation = first.calls[2]
  assert.equal(generation.method, 'POST')
  assert.equal(generation.path, '/v1/images/generations')
  assert.equal(generation.authorization, 'Bearer ' + key)
  assert.deepEqual(JSON.parse(generation.body), {
    model,
    prompt: job.prompt + '\n请按 9:16 画幅构图。',
    size: '1024x1536',
  })
  first.result.data = { url: first.origin + '/output.png?signature=mock-private-link' }
  assert.equal(await post('/api/image', job), picture)
  assert.deepEqual(first.calls[4], {
    method: 'GET',
    path: '/output.png?signature=mock-private-link',
    authorization: undefined,
    body: '',
  })

  first.result.data = { url: other.origin + '/output.png?signature=mock-private-link' }
  await post('/api/image', job, 400)
  first.result.status = 307
  first.result.location = other.origin + '/v1/images/generations'
  await post('/api/image', job, 400)
  first.result.location = ''
  first.result.status = 429
  assert.match(await post('/api/image', job, 400), /429/)
  assert.equal(first.calls.length, 8)
  assert.equal(other.calls.length, 0)

  const moved = await post('/api/config', { customImage: changed })
  assert.equal(moved.media.customImage.hasKey, false)
  assert.equal(moved.media.customImage.ready, false)
  await post('/api/image', job, 400)
  assert.equal(other.calls.length, 0)
  await post('/api/config', { customImage: { ...changed, noKey: true } })
  assert.equal(await post('/api/image', job), picture)
  assert.equal(other.calls.length, 1)
  assert.equal(other.calls[0].authorization, undefined)

  await post('/api/config', config)
  const cleared = await post('/api/config', { customImage: settings, customImageKey: '' })
  assert.equal(cleared.media.customImage.hasKey, false)
  await post('/api/test-image-api', { customImage: settings }, 400)
  await post('/api/image', job, 400)
  await post('/api/config', { customImage: null })
  assert.equal((await post('/api/status')).media.customImage.settings, undefined)
  assert.equal(first.calls.length, 8)
})

test('手填图片网关只在允许时上传参考图，同一模型可按配置切换参数映射', async (t) => {
  const mock = await endpoint(t)
  const post = await studio(t, [mock.origin])
  const settings = {
    protocol: 'gateway',
    url: mock.origin + '/v1',
    model: 'studio/custom-id',
    size: 'ratio',
    resolutionField: 'quality',
    resolution: '2K',
    references: false,
  }
  const args = { ...job, refs: [{ name: '参考', type: 'image', data: picture }] }
  await post('/api/config', { customImage: settings, customImageKey: key })
  await post('/api/image', args, 400)
  assert.equal(mock.calls.length, 0)
  await post('/api/config', { customImage: { ...settings, references: true } })
  assert.equal(await post('/api/image', args), picture)
  assert.deepEqual(
    mock.calls.map((c) => c.path),
    ['/v1/images/references', '/v1/images/generations'],
  )
  for (const c of mock.calls) assert.equal(c.authorization, 'Bearer ' + key)
  const body = JSON.parse(mock.calls[1].body)
  assert.equal(body.model, settings.model)
  assert.equal(body.quality, '2K')
  assert.equal(body.size, '9:16')
  assert.equal(body.stream, false)
  assert.equal(body.n, 1)
  assert.deepEqual(body.image_urls, ['https://cdn.example.org/ref.png'])

  await post('/api/config', {
    customImage: {
      ...settings,
      references: true,
      referenceField: 'image',
      resolutionField: 'size',
      size: 'auto',
      resolution: '2K',
      omitCount: true,
      disableWatermark: true,
    },
  })
  assert.equal(await post('/api/image', args), picture)
  assert.deepEqual(
    mock.calls.slice(2).map((c) => c.path),
    ['/v1/images/references', '/v1/images/generations'],
  )
  for (const c of mock.calls.slice(2)) assert.equal(c.authorization, 'Bearer ' + key)
  const mapped = JSON.parse(mock.calls[3].body)
  assert.equal(mapped.model, settings.model)
  assert.deepEqual(mapped.image, ['https://cdn.example.org/ref.png'])
  assert.equal(mapped.size, '2K')
  assert.equal(mapped.watermark, false)
  for (const omitted of ['n', 'quality', 'image_urls']) assert.ok(!Object.hasOwn(mapped, omitted))
})
