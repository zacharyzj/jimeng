import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { getAsset, isSea } from 'node:sea'
import { fileURLToPath } from 'node:url'
import { generate, generateImage, generateVideo, login, status, usesGeminiCLI } from './providers.ts'
import { loadCatalog, checkedOptions, transportCatalog } from './catalog.ts'
import { antigravityImageCommand, codexImageCommand } from './media.ts'
import { assertH3Idle, comfyStatus, localVideoStatus } from './comfy.ts'
import { launchH3, h3Port } from './h3-service.ts'
import { customImageStatus, testImageConnection, updateImageConfig } from './custom-image.ts'
import { customVideoStatus, updateVideoConfig, videoTask } from './custom-video.ts'
import { h3Model, wan14Model, wanSoundModel } from '../src/media.ts'
import { installed, launchComfy } from './comfy-service.ts'
import { renderLocal, soundRequest, soundStatus } from './local-render.ts'
import { frameInspectorReady, matchFaces } from './face-match.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { Config } from './providers.ts'
import type { Reference } from '../src/types.ts'
import { defaultTextTimeout, isTimeout, textTimeoutChoices } from '../src/timeouts.ts'
import { automationBridge, callDesktop } from './automation.ts'
import { inspectMcpClients, installMcpClient, mcpClients, type McpClient } from './mcp-clients.ts'
import { runStdio } from './mcp-stdio.ts'

if (process.argv.includes('--mcp')) {
  await runStdio(callDesktop)
  process.exit(0)
}

const port = Number(process.env.PORT || 4317)
const host = '127.0.0.1'
const packaged = isSea()
const reviewSkill = (
  packaged
    ? getAsset('director-review.md', 'utf8')
    : await readFile(new URL('../skills/director-review/SKILL.md', import.meta.url), 'utf8')
).replace(/^---[\s\S]+?\n---\s*/, '')
const directorSkill = packaged
  ? getAsset('muxu-director.md', 'utf8')
  : await readFile(new URL('../skills/muxu-director/SKILL.md', import.meta.url), 'utf8')
const desktop = packaged && process.argv.includes('--desktop')
const automation = automationBridge(port, desktop)
const ticket = desktop ? process.env.MUXU_DESKTOP_TICKET : undefined
delete process.env.MUXU_DESKTOP_TICKET
if (desktop && !ticket) throw Error('请从桌面工作室启动本地服务。')
const dist = packaged ? '' : fileURLToPath(new URL('../dist/', import.meta.url))
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
}
const dev =
  !packaged && process.argv.includes('--dev')
    ? await (
        await import('vite')
      ).createServer({
        server: {
          middlewareMode: true,
          hmr: { host: '127.0.0.1', port: 21000 + port },
          watch: { ignored: ['**/.local/**', '**/release/**'] },
          fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/**'] },
        },
      })
    : null

// Secrets stay in the local Node process. No unsafe redirects, remote hosts or shell parameters.
let config: Config = {}
let catalog = transportCatalog(usesGeminiCLI(config))
const fields = [
  'geminiKey',
  'deepseekKey',
  'codexModel',
  'geminiModel',
  'deepseekModel',
  'imageModel',
  'videoModel',
] as const

async function body(req: IncomingMessage, limit = 48 * 1024 * 1024) {
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    if ((size += chunk.length) > limit)
      throw Error(limit === 65536 ? '工具请求过大。' : '请求超过 48 MB，请减少参考文件。')
    parts.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('请求格式错误。')
  return data as Record<string, unknown>
}

async function api(path: string, data: Record<string, unknown>, signal: AbortSignal) {
  if (path === '/api/automation') return automation.ui(data, signal)
  if (path === '/api/mcp-clients') {
    if (!automation.enabled) throw Error('本机 MCP 服务未启用。')
    return inspectMcpClients()
  }
  if (path === '/api/install-mcp') {
    if (!automation.enabled) throw Error('本机 MCP 服务未启用。')
    const client = data.client as McpClient
    if (!mcpClients.includes(client)) throw Error('不支持的 MCP 客户端。')
    const installedClient = await installMcpClient({
      client,
      config: automation.serverConfig(),
      skillContent: data.installSkill === false ? undefined : directorSkill,
    })
    return { ...installedClient, clients: await inspectMcpClients() }
  }
  if (path === '/api/video-task') return videoTask(config, data, signal)
  if (path === '/api/local-video-status') return localVideoStatus(data, signal)
  if (path === '/api/sound-status') return soundStatus()
  if (path === '/api/sound') return soundRequest(data, signal)
  if (path === '/api/face-match') return matchFaces(data, signal)
  if (path === '/api/start-comfy') {
    const h3 = data.h3 === true || data.model === h3Model.id
    const instances = new Map()
    const current = await comfyStatus(signal, instances)
    if (h3) {
      if (current.videos?.[h3Model.id]?.ready) return current
      if (!current.canStartH3) throw Error('请检查 8191 端口、Comfy Desktop 和 H3 INT8 Turbo 权重。')
      await assertH3Idle(instances, signal)
    }
    const sound = data.model === wanSoundModel.id
    const secondary = sound
      ? !!current.port && current.canStartSound
      : data.model === wan14Model.id && current.canStart14
    if (!h3 && current.port && !secondary) return current
    signal.throwIfAborted()
    const port = h3 ? h3Port : secondary ? 8000 : 8188
    const child = h3 ? launchH3() : launchComfy(true, port, sound)
    const until = Date.now() + 180_000
    while (Date.now() < until) {
      await delay(1000, undefined, { signal })
      const status = await comfyStatus(signal)
      if (child.exitCode !== null || !child.pid)
        throw Error(
          '启动失败，请检查 ' +
            port +
            ' 端口和 ' +
            (h3 ? '.local/comfy-instance-8191/comfy.log。' : '.local/comfy.log。'),
        )
      if (h3) {
        if (status.videos?.[h3Model.id]?.ready) return status
      } else if (secondary) {
        if (sound ? status.videos?.[wanSoundModel.id]?.soundOptimized : status.videos?.[wan14Model.id]?.ready)
          return status
      } else if (status.port) return status
    }
    throw Error('ComfyUI 尚在启动，请稍后刷新状态，或查看 .local/comfy.log。')
  }
  if (path === '/api/test-image-api')
    return testImageConnection(updateImageConfig(config, data, true), signal)
  if (path === '/api/config') {
    const next = { ...config }
    if (data.textTimeoutMinutes !== undefined) {
      if (
        typeof data.textTimeoutMinutes !== 'number' ||
        !textTimeoutChoices.includes(data.textTimeoutMinutes)
      )
        throw Error('请选择有效的文本任务等待上限。')
      next.textTimeoutMinutes = data.textTimeoutMinutes
    }
    if (typeof data.preferGeminiCli === 'boolean') next.preferGeminiCli = data.preferGeminiCli
    for (const field of fields) {
      const value = data[field]
      if (value === undefined) continue
      if (typeof value !== 'string' || value.length > 512 || /[\r\n]/.test(value))
        throw Error('设置值不正确。')
      if (field.endsWith('Model') && value && !/^[a-zA-Z0-9][\w.:-]{0,127}$/.test(value))
        throw Error('模型 ID 不正确。')
      next[field] = value.trim() || undefined
    }
    config = updateVideoConfig(updateImageConfig(next, data), data)
  }
  if (path === '/api/status' || path === '/api/config') {
    const {
      geminiKey,
      deepseekKey,
      customImage: imageSettings,
      customImageKey,
      customVideo,
      customVideoKey,
      preferGeminiCli,
      textTimeoutMinutes = defaultTextTimeout,
      ...models
    } = config
    const snapshot = config
    const [providers, choices, imageCli, codexCli, comfyui] = await Promise.all([
      status(snapshot),
      loadCatalog(usesGeminiCLI(snapshot), data.refresh === true),
      antigravityImageCommand(data.refresh === true).catch(() => undefined),
      codexImageCommand(data.refresh === true).catch(() => undefined),
      comfyStatus(signal),
    ])
    if (snapshot === config) catalog = choices
    return {
      providers,
      catalog: choices,
      media: {
        frameInspector: frameInspectorReady(),
        antigravityImage: !!imageCli,
        codexImage: !!codexCli,
        customImage: customImageStatus({ customImage: imageSettings, customImageKey }),
        customVideo: customVideoStatus({ customVideo, customVideoKey }),
        comfyui: { ...comfyui, canStart: !comfyui.port && installed() },
      },
      desktop,
      automation: automation.enabled,
      models,
      preferGeminiCli,
      textTimeoutMinutes,
      keys: { gemini: !!geminiKey, deepseek: !!deepseekKey },
    }
  }
  const { provider, prompt, ratio, seconds } = data
  if (path === '/api/login' && (provider === 'codex' || provider === 'gemini')) return login(provider)
  if (typeof prompt !== 'string' || !prompt.trim()) throw Error('缺少生成内容。')
  const refs = (data.refs ?? []) as Reference[]
  if (
    !Array.isArray(refs) ||
    refs.length > 10 ||
    refs.some(
      (r) =>
        !r ||
        typeof r.name !== 'string' ||
        typeof r.data !== 'string' ||
        !['image', 'video'].includes(r.type) ||
        !r.data.startsWith('data:' + r.type + '/'),
    )
  )
    throw Error('参考格式错误。')
  if (
    path === '/api/text' &&
    (provider === 'codex' ||
      provider === 'gemini' ||
      provider === 'deepseek' ||
      provider === 'antigravity' ||
      provider === 'harness')
  ) {
    return generate(
      provider,
      data.directorReview === true ? reviewSkill + '\n\n' + prompt : prompt,
      refs,
      config,
      signal,
      checkedOptions(provider, data, catalog),
    )
  }
  if (typeof ratio !== 'string' || !['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(ratio))
    throw Error('画面比例不正确。')
  if (path === '/api/image') {
    const make = () => generateImage(prompt, refs, ratio, config, signal, data)
    return provider === 'comfyui' ? renderLocal(signal, make) : make()
  }
  if (
    path === '/api/video' &&
    typeof seconds === 'number' &&
    Number.isInteger(seconds) &&
    seconds >= 3 &&
    seconds <= 15
  ) {
    const make = () => generateVideo(prompt, refs, ratio, seconds, config, signal, data)
    // A tracked render acquires the same GPU queue with its own cancellation
    // signal so that a disconnected WebView can reconnect to it later.
    return provider === 'comfyui' && data.localRun === undefined ? renderLocal(signal, make) : make()
  }
  throw Error('不支持此请求。')
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const authority = req.headers.host
  if (authority !== host + ':' + port && authority !== 'localhost:' + port) return res.writeHead(403).end()
  if (req.url === '/automation/command') {
    if (!automation.authorized(req)) return res.writeHead(403).end()
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    try {
      res.end(JSON.stringify(await automation.command(await body(req, 65536), req)))
    } catch (e) {
      res
        .writeHead(400)
        .end(
          JSON.stringify({
            error: e instanceof Error && !(e instanceof SyntaxError) ? e.message : '无效的工具请求。',
          }),
        )
    }
    return
  }
  // The native host adds this per-launch header only to its own WebView.
  if (desktop && req.headers['x-muxu-session'] !== ticket) return res.writeHead(403).end()
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  if (desktop) res.setHeader('Cache-Control', 'no-store')
  const path = req.url!.split('?')[0]
  if (path === '/api/automation-export') {
    if (
      req.method !== 'POST' ||
      req.headers.origin !== 'http://' + authority ||
      req.headers['content-type'] !== 'application/octet-stream'
    )
      return res.writeHead(403).end()
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      res.end(JSON.stringify({ value: await automation.saveExport(req) }))
    } catch (e) {
      res.writeHead(400).end(JSON.stringify({ error: e instanceof Error ? e.message : '导出失败。' }))
    }
    return
  }
  if (path.startsWith('/api/')) {
    if (
      req.method !== 'POST' ||
      req.headers.origin !== 'http://' + authority ||
      req.headers['content-type'] !== 'application/json'
    )
      return res.writeHead(403).end()
    const controller = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    // JSON allows leading whitespace. Send a heartbeat only for slow tasks,
    // keeping the WebView connection active while a non-streaming CLI thinks.
    let pulse: NodeJS.Timeout | undefined
    try {
      const input = await body(req)
      if (
        [
          '/api/text',
          '/api/image',
          '/api/video',
          '/api/video-task',
          '/api/sound',
          '/api/face-match',
          '/api/start-comfy',
        ].includes(path)
      ) {
        pulse = setInterval(() => {
          if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) res.write('\n')
        }, 25000)
        pulse.unref()
      }
      const value = await api(path, input, controller.signal)
      if (!res.destroyed) res.end(JSON.stringify({ value }))
    } catch (err) {
      if (res.destroyed) return
      const error = isTimeout(err)
        ? '任务等待超时，请检查服务状态后重试。'
        : err instanceof Error && !(err instanceof SyntaxError)
          ? err.message
          : '请求处理失败。'
      // A heartbeat has already committed HTTP 200. Clients also check the
      // JSON error field, including when the transport completed normally.
      if (!res.headersSent) res.statusCode = 400
      res.end(JSON.stringify({ error }))
    } finally {
      clearInterval(pulse)
    }
    return
  }
  if (dev) return dev.middlewares(req, res)
  const key = path === '/' ? 'index.html' : path.slice(1)
  const type =
    key === 'cmaps/LICENSE' || key === 'licenses.txt' ? 'text/plain; charset=utf-8' : mime[extname(key)]
  if (!type || !path.startsWith('/') || !['GET', 'HEAD'].includes(req.method || ''))
    return res.writeHead(404).end()
  try {
    if (packaged) {
      // Only serve files embedded at build time, regardless of the current directory.
      const bytes = Buffer.from(getAsset(key))
      return res.writeHead(200, { 'Content-Type': type }).end(bytes)
    }
    const file = resolve(dist, key)
    if (!file.startsWith(resolve(dist) + sep)) return res.writeHead(404).end()
    const bytes = await readFile(file)
    res.writeHead(200, { 'Content-Type': type }).end(bytes)
  } catch {
    res.writeHead(404).end()
  }
})
const origin = 'http://' + host + ':' + port
const open =
  !packaged &&
  process.argv.includes('--open') &&
  !process.argv.includes('--no-open') &&
  process.platform === 'win32'
if (packaged) process.title = '幕序 · 短剧工作室'
function showStudio() {
  console.log('幕序 · 短剧工作室  ' + origin)
  if (open)
    spawn(
      resolve(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'),
      ['url.dll,FileProtocolHandler', origin],
      { windowsHide: true, stdio: 'ignore' },
    ).on('error', () => console.log('请用浏览器打开上方地址。'))
}
server.on('error', async (error: NodeJS.ErrnoException) => {
  if (desktop) {
    console.log(error.code === 'EADDRINUSE' ? 'PORT_BUSY' : 'START_FAILED')
    process.exit(1)
  }
  if (packaged && process.argv.includes('--supervised')) process.stdin.pause()
  if ((packaged || open) && error.code === 'EADDRINUSE') {
    const index = await fetch(origin, { signal: AbortSignal.timeout(5000), redirect: 'error' })
      .then((r) => r.text())
      .catch(() => '')
    if (index.includes('<title>幕序 · 短剧工作室</title>')) return showStudio()
  }
  console.error('本地服务无法启动，请检查端口 ' + port + ' 是否已被占用。', error.code)
  process.exitCode = 1
  if (open && process.stdin.isTTY) {
    console.log('按回车键关闭此窗口。')
    process.stdin.once('data', () => process.stdin.pause())
  }
})
if (desktop || (packaged && process.argv.includes('--supervised'))) {
  // Closing the parent process also closes its private pipe, even after a crash.
  process.stdin.once('end', () => {
    server.close()
    server.closeAllConnections()
    setTimeout(() => process.exit(0), 600).unref()
  })
  process.stdin.resume()
}
server.listen(port, host, () => {
  if (desktop) console.log('READY')
  else showStudio()
})
