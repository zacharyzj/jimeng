import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { test } from 'node:test'

const host = '127.0.0.1'

async function freePort() {
  const probe = createServer().listen(0, host)
  await once(probe, 'listening')
  const address = probe.address()
  probe.close()
  await once(probe, 'close')
  assert.ok(address && typeof address !== 'string')
  return address.port
}

test('loopback service boundaries', { timeout: 20_000 }, async (t) => {
  const port = await freePort()
  const origin = 'http://' + host + ':' + port
  // Intentionally inherit neither model credentials nor the CLI search path.
  const server = spawn(process.execPath, ['server/index.ts'], {
    cwd: new URL('../', import.meta.url),
    windowsHide: true,
    env: { PORT: String(port), PATH: '', SystemRoot: process.env.SystemRoot },
  })
  const closed = once(server, 'close')
  t.after(async () => {
    server.kill()
    await closed
  })
  let stderr = ''
  server.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  await Promise.race([
    once(server.stdout, 'data'),
    closed.then(() => {
      throw Error('测试服务启动失败 ' + stderr)
    }),
  ])

  function send(path: string, data: unknown = {}, headers: Record<string, string> = {}, method = 'POST') {
    return new Promise<{ code: number; text: string }>((resolve, reject) => {
      const req = request(
        {
          host,
          port,
          path,
          method,
          agent: false,
          headers: { origin, 'content-type': 'application/json', ...headers },
        },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => {
            text += chunk
          })
          res.on('end', () => resolve({ code: res.statusCode!, text }))
          res.on('error', reject)
        },
      )
      req.setTimeout(5000, () => req.destroy(new Error('测试服务响应超时')))
      req.on('error', reject)
      req.end(method === 'GET' ? undefined : typeof data === 'string' ? data : JSON.stringify(data))
    })
  }

  await t.test('rejects foreign hosts, cross-site forms, missing origin and GET calls', async () => {
    const invalidHeaders: Record<string, string>[] = [
      { host: 'other.invalid', origin: 'http://other.invalid' },
      { origin: 'http://other.invalid' },
      { origin: '' },
      { 'content-type': 'text/plain' },
    ]
    for (const headers of invalidHeaders) assert.equal((await send('/api/status', {}, headers)).code, 403)
    assert.equal((await send('/api/status', {}, {}, 'GET')).code, 403)
    assert.equal((await send('/../server/index.ts', {}, {}, 'GET')).code, 404)
    assert.equal((await send('/package.json', {}, {}, 'GET')).code, 404)
  })

  await t.test('configuration exposes readiness and model names only, and supports disconnect', async () => {
    const before = await send('/api/status')
    assert.equal(before.code, 200)
    const initial = JSON.parse(before.text).value
    assert.equal(initial.textTimeoutMinutes, 60)
    assert.equal(initial.providers.codex.cli, false)
    assert.equal(initial.media.antigravityImage, false)
    assert.equal(initial.media.codexImage, false)
    assert.equal(typeof initial.media.comfyui.ready, 'boolean')
    assert.ok(initial.catalog.codex.length > 0)
    assert.ok(initial.catalog.harness[0].efforts.includes('off'))
    assert.ok(initial.catalog.gemini[0].efforts.includes('high'))
    assert.deepEqual(initial.keys, { gemini: false, deepseek: false })
    const updated = await send('/api/config', {
      deepseekKey: 'private-key-1',
      geminiKey: 'private-key-2',
      deepseekModel: 'test-v2',
      textTimeoutMinutes: 45,
    })
    assert.equal(updated.code, 200)
    assert.equal(JSON.parse(updated.text).value.textTimeoutMinutes, 45)
    assert.doesNotMatch(updated.text, /private-key/)
    assert.equal((await send('/api/config', { deepseekKey: '', codexModel: '--help' })).code, 400)
    const result = await send('/api/status')
    assert.doesNotMatch(result.text, /private-key/)
    const { keys, providers, models } = JSON.parse(result.text).value
    assert.equal(JSON.parse(result.text).value.textTimeoutMinutes, 45)
    assert.deepEqual(keys, { gemini: true, deepseek: true })
    assert.equal(providers.deepseek.ready, true)
    assert.equal(models.deepseekModel, 'test-v2')
    const invalid = await send('/api/text', {
      provider: 'harness',
      prompt: '大纲',
      model: 'deepseek-flash',
      effort: 'xhigh',
    })
    assert.equal(invalid.code, 400)
    assert.match(JSON.parse(invalid.text).error, /思考强度/)
    const removed = await send('/api/config', { deepseekKey: '', geminiKey: '' })
    assert.deepEqual(JSON.parse(removed.text).value.keys, initial.keys)
  })

  await t.test('invalid input never reaches a model or echoes request secrets', async () => {
    const cases: [string, unknown][] = [
      ['/api/config', '{"geminiKey":"private-key",}'],
      ['/api/config', { textTimeoutMinutes: 1 }],
      ['/api/config', { textTimeoutMinutes: '60' }],
      ['/api/config', { geminiKey: 'private-key\nnext-header' }],
      ['/api/text', { provider: 'gemini', prompt: ' ' }],
      [
        '/api/text',
        { provider: 'codex', prompt: '剧本', refs: [{ type: 'image', name: 'a', data: 'file:///a' }] },
      ],
      ['/api/text', { provider: 'deepseek', prompt: '剧本', refs: [null] }],
      ['/api/image', { prompt: '图片', ratio: '0:0' }],
      ['/api/image', { prompt: '图片', ratio: '9:16', provider: 'codex', model: 'unsupported' }],
      ['/api/image', { prompt: '图片', ratio: '9:16', provider: 'comfyui', model: 'wan2.2-ti2v-5b' }],
      ['/api/sound', { kind: 'sync', video: 'C:/video', audio: '' }],
      ['/api/sound', { kind: 'speech', voice: 'bad', text: 'test' }],
      ['/api/sound', { kind: 'music', seconds: 99999, prompt: 'test' }],
      ['/api/video', { prompt: '分镜', ratio: '9:16', seconds: 10, provider: 'comfyui' }],
      ['/api/image', { prompt: '图片', ratio: '9:16', provider: 'antigravity', resolution: '2K' }],
      ['/api/video', { prompt: '分镜', ratio: '9:16', seconds: 5, provider: 'antigravity' }],
      ['/api/video', { prompt: '分镜', ratio: '9:16', seconds: 5, provider: 'codex' }],
      ['/api/video', { prompt: '分镜', ratio: '9:16', seconds: 16 }],
      ['/api/video', { prompt: '分镜', ratio: '9:16', seconds: 1 }],
      ['/api/login', { provider: 'unknown' }],
    ]
    for (const [path, input] of cases) {
      const response = await send(path, input)
      assert.equal(response.code, 400, path)
      assert.ok(JSON.parse(response.text).error)
      assert.doesNotMatch(response.text, /private-key/)
    }
  })
})
