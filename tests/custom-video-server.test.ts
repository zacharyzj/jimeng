import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Agent, fetch } from 'undici'
import type { CustomVideoSettings } from '../src/customVideo.ts'

const host = '127.0.0.1'
const key = 'mock-private-video-key'
const signedPath = '/output.mp4?signature=mock-private-link'
const mp4 = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex')
const frame =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const slot = { projectId: 'test-project', shotId: 'scene-1' }
const shot = { ...slot, prompt: 'mock-private-prompt', ratio: '9:16', seconds: 3 }
const list = { action: 'list', projectId: slot.projectId, shots: [{ shotId: slot.shotId }] }
const privateData = /mock-private|customVideoKey|authorization|data:image/i

async function listen(server: Server) {
  server.listen(0, host)
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return 'http://' + host + ':' + address.port
}

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'muxu-video-'))
  const calls: { method?: string; path?: string; authorization?: string; body: string }[] = []
  const replies: ('disconnect' | { status?: number; json: unknown })[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) body += part
    calls.push({ method: req.method, path: req.url, authorization: req.headers.authorization, body })
    if (req.url === signedPath) return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(mp4)
    const reply = replies.shift()
    if (!reply) return res.writeHead(404).end()
    if (reply === 'disconnect') return res.destroy()
    res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', 'Retry-After': '1' })
    res.end(JSON.stringify(reply.json))
  })
  const gateway = await listen(server)
  const client = new Agent()
  let close = async () => {}
  t.after(async () => {
    await close()
    await client.destroy()
    const stopped = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await stopped
    await rm(home, { recursive: true, force: true })
  })

  async function start() {
    await close()
    const probe = createServer()
    const origin = await listen(probe)
    probe.close()
    await once(probe, 'close')
    // Also block the local model probes triggered by /api/config.
    const guard = [
      'const send = globalThis.fetch',
      'globalThis.fetch = async (url, init) => {',
      ' if (new URL(url).origin !== ' + JSON.stringify(gateway) + ') throw Error("Outside fixture")',
      ' return send(url, init)',
      '}',
    ].join('\n')
    const child = spawn(
      process.execPath,
      ['--import', 'data:text/javascript,' + encodeURIComponent(guard), 'server/index.ts'],
      {
        cwd: new URL('../', import.meta.url),
        windowsHide: true,
        env: {
          PORT: new URL(origin).port,
          PATH: '',
          SystemRoot: process.env.SystemRoot,
          MUXU_STUDIO_HOME: join(home, 'MuxuStudio'),
          LOCALAPPDATA: home,
          USERPROFILE: home,
          HOME: home,
          CODEX_HOME: home,
        },
      },
    )
    const stopped = once(child, 'close')
    close = async () => {
      child.kill()
      await stopped
    }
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

    async function post(path: string, data: unknown, expected = 200) {
      const response = await fetch(origin + path, {
        dispatcher: client,
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(data),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      const text = await response.text()
      assert.doesNotMatch(text, privateData)
      assert.equal(response.status, expected, path + ' ' + text.slice(0, 150))
      const result = JSON.parse(text)
      if (expected !== 200) assert.ok(result.error)
      return expected === 200 ? result.value : result.error
    }
    return {
      task: (data: unknown, expected = 200) => post('/api/video-task', data, expected),
      configure: async (settings: CustomVideoSettings) => {
        const status = await post('/api/config', { customVideo: settings, customVideoKey: key })
        assert.deepEqual(status.media.customVideo.settings, settings)
        assert.equal(status.media.customVideo.ready, true)
        assert.equal(status.media.customVideo.hasKey, true)
      },
    }
  }

  async function checkRecords() {
    const dir = join(home, 'MuxuStudio', 'video-jobs')
    const files = (await readdir(dir, { recursive: true })).filter((name) => name.endsWith('.json'))
    assert.ok(files.length)
    for (const file of files) assert.doesNotMatch(await readFile(join(dir, file), 'utf8'), privateData)
  }
  return { gateway, calls, replies, start, checkRecords }
}

test(
  '视频服务重启后只续查同一任务，下载不带密钥，重复提交和旧窗口都不能再扣费',
  { timeout: 30_000 },
  async (t) => {
    const { gateway, calls, replies, start, checkRecords } = await fixture(t)
    const settings: CustomVideoSettings = {
      url: gateway + '/v1',
      protocol: 'evolink',
      model: 'test/text',
      mode: 'text',
      resolution: '720p',
      audio: true,
    }
    const submit = { ...shot, action: 'submit', settings }
    const first = await start()
    await first.configure(settings)
    replies.push({ json: { id: 'task_1', status: 'pending' } })
    const job = await first.task(submit)
    assert.equal(job.state, 'pending')
    assert.equal(job.seconds, 4)
    assert.equal(job.taskId, 'task_1')
    assert.match(await first.task(submit, 400), /重复/)
    await checkRecords()

    const { task, configure } = await start()
    assert.equal((await task(list))[0].compatible, false)
    await configure(settings)
    assert.deepEqual(await task(list), [job])
    assert.match(await task(submit, 400), /重复/)
    const poll = { ...slot, action: 'poll', token: job.token }
    await task({ ...poll, token: 'stale-token' }, 400)
    assert.equal(calls.length, 1)
    await delay(Math.max(0, job.nextPoll - Date.now()) + 10)
    replies.push({ json: { status: 'completed', results: [gateway + signedPath] } })
    assert.deepEqual(await task(poll), {
      state: 'completed',
      data: 'data:video/mp4;base64,' + mp4.toString('base64'),
    })
    assert.equal((await task(list))[0].state, 'delivered')
    await checkRecords()
    await task(submit, 400)
    assert.deepEqual(await task({ ...list, shots: [{ shotId: slot.shotId, receipt: job.token }] }), [])
    assert.deepEqual(
      calls.map(({ method, path }) => [method, path]),
      [
        ['POST', '/v1/videos/generations'],
        ['GET', '/v1/tasks/task_1'],
        ['GET', signedPath],
      ],
    )
    assert.deepEqual(
      calls.map((c) => c.authorization),
      ['Bearer ' + key, 'Bearer ' + key, undefined],
    )
  },
)

test(
  '方舟首帧提交断线时保留未知记录，手动补录后仅查询，明确失败需确认才能解除',
  { timeout: 30_000 },
  async (t) => {
    const { gateway, calls, replies, start, checkRecords } = await fixture(t)
    const { task, configure } = await start()
    const settings: CustomVideoSettings = {
      url: gateway + '/api/v3',
      protocol: 'ark',
      model: 'test-image',
      mode: 'image',
      resolution: '1080p',
      audio: false,
    }
    await configure(settings)
    const submit = { ...shot, action: 'submit', settings, frame }
    replies.push('disconnect')
    assert.match(await task(submit, 400), /未知/)
    const [job] = await task(list)
    assert.equal(job.state, 'unknown')
    assert.equal(job.taskId, undefined)
    await checkRecords()
    assert.match(await task(submit, 400), /重复/)
    const attach = { ...slot, token: job.token, action: 'attach', taskId: 'attached-1' }
    await task({ ...attach, taskId: '../other' }, 400)
    await task({ ...attach, taskId: key }, 400)
    assert.equal((await task(attach)).state, 'pending')
    await task({ ...attach, taskId: 'other' }, 400)
    assert.equal(calls.length, 1)
    const path = '/api/v3/contents/generations/tasks'
    assert.equal(calls[0].path, path)
    assert.equal(JSON.parse(calls[0].body).content[1].image_url.url, frame)
    const poll = { ...slot, action: 'poll', token: job.token }
    replies.push({ status: 500, json: { error: { message: key } } })
    await task(poll, 400)
    assert.equal((await task(list))[0].state, 'pending')
    replies.push({ json: { status: 'failed', error: { message: key } } })
    await task(poll, 400)
    assert.equal((await task(list))[0].state, 'failed')
    await task(submit, 400)
    const release = { ...slot, action: 'release', token: job.token }
    await task(release, 400)
    await task({ ...release, confirm: true, token: 'stale-token' }, 400)
    assert.equal(await task({ ...release, confirm: true }), true)
    assert.deepEqual(await task(list), [])
    assert.deepEqual(
      calls.map(({ method, path }) => [method, path]),
      [
        ['POST', path],
        ['GET', path + '/attached-1'],
        ['GET', path + '/attached-1'],
      ],
    )
  },
)
