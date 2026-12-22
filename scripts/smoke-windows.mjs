import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

assert.equal(process.platform, 'win32', '请在 Windows 上验证打包产物。')
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const source = process.argv[2]
  ? resolve(process.argv[2])
  : new URL(`../release/MuxuStudio-${version}-win-x64.exe`, import.meta.url)
const dist = resolve(import.meta.dirname, '../dist')
const host = '127.0.0.1'
const probe = createServer().listen(0, host)
await once(probe, 'listening')
const { port } = probe.address()
probe.close()
await once(probe, 'close')
const origin = `http://${host}:${port}`
const json = { origin, 'content-type': 'application/json' }

// Use raw HTTP paths and Host headers, without URL normalization or redirects.
async function send(path, method = 'GET', headers = {}) {
  const req = request({ host, port, method, path, headers, signal: AbortSignal.timeout(30_000) })
  const response = once(req, 'response')
  req.end(method === 'POST' ? '{}' : undefined)
  const [res] = await response
  const chunks = []
  for await (const chunk of res) chunks.push(chunk)
  return { code: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }
}

async function checkFiles() {
  const files = (await readdir(dist, { recursive: true, withFileTypes: true })).filter((f) => f.isFile())
  assert.ok(
    files.some((f) => f.name.endsWith('.bcmap')),
    '缺少 PDF 中文字符映射',
  )
  assert.ok(
    files.some((f) => /^pdf\.worker.*\.mjs$/.test(f.name)),
    '缺少 PDF Worker',
  )
  for (const file of files) {
    const absolute = join(file.parentPath, file.name)
    const path = '/' + relative(dist, absolute).split(sep).join('/')
    const { code, body, type } = await send(path)
    assert.equal(code, 200, path)
    assert.ok(body.equals(await readFile(absolute)), '资源内容不匹配 ' + path)
    if (/\.m?js$/.test(path)) assert.match(type, /javascript/, path)
    if (path.endsWith('.css')) assert.match(type, /text\/css/, path)
  }
  return files.length
}

async function checkApi() {
  const result = await send('/api/status', 'POST', json)
  assert.equal(result.code, 200)
  const { providers, keys, textTimeoutMinutes } = JSON.parse(result.body).value
  assert.equal(textTimeoutMinutes, 60, '桌面默认文本任务等待上限应为 60 分钟')
  assert.deepEqual(keys, { deepseek: false, gemini: false })
  for (const id of ['codex', 'gemini', 'deepseek', 'antigravity', 'harness'])
    assert.equal(providers[id].ready, false, id)
  for (const headers of [
    { ...json, host: 'other.invalid' },
    { ...json, origin: 'http://other.invalid' },
    { 'content-type': 'application/json' },
    { ...json, 'content-type': 'text/plain' },
  ]) {
    assert.equal((await send('/api/status', 'POST', headers)).code, 403)
  }
  assert.equal((await send('/api/status')).code, 403)
  for (const path of ['/package.json', '/../server/index.ts', '/../index.html', '/%2e%2e/index.html']) {
    assert.equal((await send(path)).code, 404, path)
  }
}

// The child gets a standalone copy and no credentials, CLI path, or Node configuration.
const temp = await realpath(tmpdir())
const prefix = '幕序 独立验收-'
const cwd = await mkdtemp(join(temp, prefix))
const exe = join(cwd, '测试 工作室.exe')
const children = []
async function launch() {
  const child = spawn(exe, ['--no-open'], {
    cwd,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      PORT: String(port),
      PATH: '',
      USERPROFILE: cwd,
      TEMP: cwd,
      TMP: cwd,
      SystemRoot: process.env.SystemRoot,
    },
  })
  const closed = new Promise((done) => child.once('close', done))
  children.push({ child, closed })
  await once(child, 'spawn')
  return { child, closed }
}

try {
  await copyFile(source, exe)
  const { child } = await launch()
  const deadline = Date.now() + 60_000
  while (true) {
    assert.equal(child.exitCode, null, '主进程启动后意外退出')
    try {
      const home = await send('/')
      assert.equal(home.code, 200)
      assert.ok(home.body.equals(await readFile(join(dist, 'index.html'))), '首页内容不匹配')
      break
    } catch (err) {
      if (err.code !== 'ECONNREFUSED' || Date.now() >= deadline) throw err
      await delay(100)
    }
  }
  const count = await checkFiles()
  const notices = await send('/licenses.txt')
  assert.equal(notices.code, 200)
  assert.match(notices.body.toString(), /Node\.js v[0-9]+/)
  await checkApi()
  const second = await launch()
  const code = await Promise.race([second.closed, delay(10_000, 'timeout', { ref: false })])
  assert.equal(code, 0, '重复启动未正常退出')
  assert.equal(child.exitCode, null, '主进程意外退出')
  assert.equal((await send('/')).code, 200)
  console.log(`Windows EXE 验收通过，已核对 ${count} 个资源文件、本地接口、访问限制与重复启动。`)
} finally {
  for (const { child } of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  await Promise.all(children.map(({ closed }) => closed))
  // The desktop EXE also extracts a versioned runtime in the temporary profile.
  const directory = await realpath(cwd)
  assert.equal(directory, cwd)
  assert.equal(dirname(directory), temp)
  assert.ok(basename(directory).startsWith(prefix))
  await rm(directory, { recursive: true, force: true, maxRetries: 12 })
}
