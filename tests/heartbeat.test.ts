import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

test('长任务心跳后能读取成功或失败的 JSON，断开连接会清理 CLI 和心跳', { timeout: 20_000 }, async (t) => {
  const host = '127.0.0.1'
  const probe = createServer().listen(0, host)
  await once(probe, 'listening')
  const address = probe.address()
  probe.close()
  await once(probe, 'close')
  assert.ok(address && typeof address !== 'string')
  const origin = 'http://' + host + ':' + address.port
  const root = await mkdtemp(join(tmpdir(), 'muxu-heartbeat-'))
  const win = process.platform === 'win32'
  const cli = join(root, win ? 'node_modules/@openai/codex/bin/codex.js' : 'codex')
  await mkdir(dirname(cli), { recursive: true })
  // The CLI cannot finish before the caller actually receives a heartbeat.
  await writeFile(
    cli,
    `#!${process.execPath}
      const fs = require('node:fs')
      const input = fs.readFileSync(0, 'utf8')
      fs.writeFileSync('../ready', '')
      setTimeout(() => process.exit(2), 10000).unref()
      const waiting = setInterval(() => {
        if (!fs.existsSync('../finish')) return
        clearInterval(waiting)
        if (input.endsWith('fail')) process.exit(1)
        console.log('已完成')
      }, 10)
    `,
    { mode: 0o700 },
  )
  // Accelerate only the server clocks. Keep real HTTP, process and abort handling.
  const boot = `
    import { existsSync } from 'node:fs'
    const { setInterval, clearInterval } = globalThis
    const pulses = new Set()
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    let clock
    AbortSignal.timeout = ms => {
      if (ms !== 60 * 60_000) return timeout(ms)
      clock = new AbortController()
      return clock.signal
    }
    globalThis.setInterval = (fn, ms, ...args) => {
      if (ms !== 25000) return setInterval(fn, ms, ...args)
      const pulse = setInterval(() => {
        if (existsSync(${JSON.stringify(join(root, 'ready'))})) fn()
        if (existsSync(${JSON.stringify(join(root, 'expire'))})) {
          clock?.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
        }
      }, 10)
      pulses.add(pulse)
      return pulse
    }
    globalThis.clearInterval = (id) => {
      clearInterval(id)
      if (pulses.delete(id)) process.stdout.write('cleared')
    }
    await import('./server/index.ts')
  `
  const server = spawn(process.execPath, ['--input-type=module', '-e', boot], {
    cwd: new URL('../', import.meta.url),
    windowsHide: true,
    env: {
      PORT: String(address.port),
      PATH: root,
      TEMP: root,
      TMP: root,
      TMPDIR: root,
      SystemRoot: process.env.SystemRoot,
    },
  })
  const closed = once(server, 'close')
  t.after(async () => {
    server.kill()
    await closed
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(5000) })
  for (const prompt of ['success', 'fail', 'timeout', 'cancel']) {
    const controller = new AbortController()
    const deadline = AbortSignal.timeout(5000)
    const response = await fetch(origin + '/api/text', {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'codex', prompt }),
      signal: AbortSignal.any([controller.signal, deadline]),
    })
    assert.equal(response.status, 200)
    const cleared = once(server.stdout, 'data', { signal: deadline })
    if (prompt === 'cancel') {
      controller.abort()
      await assert.rejects(response.json(), { name: 'AbortError' })
    } else if (prompt === 'timeout') {
      await writeFile(join(root, 'expire'), '')
      const { error } = await response.json()
      assert.match(error, /Codex 文字生成等待超时.*60 分钟.*最长等待时间/)
      assert.doesNotMatch(error, /The operation was aborted/)
      await unlink(join(root, 'expire'))
    } else {
      await writeFile(join(root, 'finish'), '')
      const text = await response.text()
      assert.match(text, /^\n+/)
      if (prompt === 'success') assert.deepEqual(JSON.parse(text), { value: '已完成' })
      else assert.match(JSON.parse(text).error, /CLI 运行失败/)
      await unlink(join(root, 'finish'))
    }
    assert.equal((await cleared)[0].toString(), 'cleared')
    assert.ok(!(await readdir(root)).some((name) => name.startsWith('jimeng-')))
    await unlink(join(root, 'ready'))
  }
})
