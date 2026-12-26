import { randomBytes, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { link, lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { isSea } from 'node:sea'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { studioHome } from './component-root.ts'
import { validateCall } from './mcp-tools.ts'

const customDir = process.env.MUXU_AUTOMATION_DIR
const defaultHome = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'MuxuStudio')
const directory = resolve(customDir || join(studioHome || defaultHome, 'Automation'))
const session = join(directory, 'session.json')
const unavailable = '请打开支持 MCP 的幕序，在「Agent 任务」中开启本机 MCP 并选择共享范围。'
const timeout = '工作室未及时响应。请先用原 requestId 查询或重试，避免重复提交。'

// Only the stdio adapter reads the short-lived session. No host, path, session
// token or model configuration is accepted as a tool argument.
export async function callDesktop(name: string, args: Record<string, unknown>, signal: AbortSignal) {
  const conn = await readFile(session, 'utf8')
    .then((s) => JSON.parse(s))
    .catch(() => null)
  if (
    !Number.isInteger(conn?.port) ||
    conn.port < 1024 ||
    conn.port > 65535 ||
    !/^[0-9a-f]{64}$/.test(conn.token)
  )
    throw Error(unavailable)
  if (!Number.isSafeInteger(conn.pid) || conn.pid <= 0) throw Error(unavailable)
  try {
    process.kill(conn.pid, 0)
  } catch {
    throw Error(unavailable)
  }
  const waitMs = name === 'start_local_service' ? 185000 : 18000
  const reply = await fetch('http://127.0.0.1:' + conn.port + '/automation/command', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(waitMs)]),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + conn.token },
    body: JSON.stringify({ name, args: validateCall(name, args) }),
  }).catch((e) => {
    throw Error(e.name === 'TimeoutError' ? timeout : unavailable)
  })
  if (reply.status === 403) throw Error(unavailable)
  const result = (await reply.json()) as { error?: string; value?: unknown }
  if (!reply.ok || result.error) throw Error(result.error || timeout)
  return result.value
}

type Packet = { id: string; name: string; args: Record<string, unknown> }
type Pending = { packet: Packet; sent: boolean; settle: (res: unknown) => void }
export function automationBridge(port: number, desktop: boolean) {
  // A normal browser preview must never replace the packaged app's session.
  const enabled = desktop || !!customDir
  let token = ''
  let owner = ''
  let wake: (() => void) | undefined
  const pending = new Map<string, Pending>()
  function clear() {
    owner = token = ''
    wake?.()
    for (const item of pending.values()) item.settle({ error: unavailable })
  }
  function authorized(req: IncomingMessage) {
    return (
      !!token &&
      req.headers.authorization === 'Bearer ' + token &&
      !req.headers.origin &&
      !req.headers['sec-fetch-site'] &&
      req.method === 'POST' &&
      req.headers['content-type'] === 'application/json'
    )
  }
  async function command(data: Record<string, unknown>, req: IncomingMessage) {
    if (!authorized(req)) throw Error(unavailable)
    if (pending.size >= 24) throw Error('请求过多，请稍后重试。')
    if (typeof data.name !== 'string') throw Error('工具名不合法。')
    const packet = { id: randomUUID(), name: data.name, args: validateCall(data.name, data.args) }
    const waitMs = data.name === 'start_local_service' ? 180000 : 15000
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle({ error: timeout }), waitMs)
      function settle(result: unknown) {
        clearTimeout(timer)
        pending.delete(packet.id)
        resolve(result)
      }
      pending.set(packet.id, { packet, sent: false, settle })
      wake?.()
    })
  }
  function serverConfig() {
    return {
      command: process.execPath,
      args: [...(isSea() ? [] : [fileURLToPath(new URL('./index.ts', import.meta.url))]), '--mcp'],
      env: { MUXU_AUTOMATION_DIR: directory },
    }
  }
  async function ui(data: Record<string, unknown>, signal: AbortSignal) {
    if (!enabled) throw Error(unavailable)
    const client = data.client
    if (typeof client !== 'string' || !/^[0-9a-f-]{36}$/.test(client)) throw Error('无效的工作室会话。')
    if (data.op === 'connect') {
      clear()
      owner = client
      token = randomBytes(32).toString('hex')
      const contents = JSON.stringify({ port, token, pid: process.pid })
      await mkdir(directory, { recursive: true })
      const tmp = session + '.' + randomUUID()
      await writeFile(tmp, contents, { mode: 0o600, flag: 'wx' })
      if (owner !== client) {
        await unlink(tmp)
        throw Error(unavailable)
      }
      await rename(tmp, session)
      return serverConfig()
    }
    if (!owner || client !== owner) throw Error(unavailable)
    if (data.op === 'disconnect') {
      clear()
      await unlink(session).catch(() => {})
      return true
    }
    if (data.op === 'reply' && typeof data.id === 'string') {
      pending.get(data.id)?.settle(data.error ? { error: data.error } : { value: data.value })
      return true
    }
    if (data.op !== 'poll') throw Error('无效的工作室请求。')
    const next = () => Array.from(pending.values()).find((item) => !item.sent)
    if (!next())
      await new Promise<void>((resolve) => {
        wake?.()
        const finish = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', finish)
          if (wake === finish) wake = undefined
          resolve()
        }
        const timer = setTimeout(finish, 10000)
        wake = finish
        signal.addEventListener('abort', finish, { once: true })
        if (signal.aborted) finish()
      })
    signal.throwIfAborted()
    if (client !== owner) return null
    const item = next()
    if (item) item.sent = true
    return item?.packet || null
  }
  async function saveExport(req: IncomingMessage) {
    if (!enabled || !owner || req.headers['x-muxu-worker'] !== owner) throw Error(unavailable)
    const size = Number(req.headers['content-length'])
    if (!Number.isSafeInteger(size) || size <= 0 || size > 4 * 1024 ** 3)
      throw Error('自动导出单文件上限为 4 GB。')
    const name = req.headers['x-muxu-export']
    if (typeof name !== 'string' || !/^E\d+-[a-f0-9-]{36}\.(mp4|webm)$/.test(name))
      throw Error('无效的导出文件名。')
    const path = join(directory, 'Exports')
    await mkdir(path, { recursive: true })
    const file = join(path, name)
    const tmp = file + '.' + randomUUID() + '.part'
    try {
      await pipeline(req, createWriteStream(tmp, { flags: 'wx' }))
      // A resumed job never replaces a pre-existing export.
      try {
        await link(tmp, file)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        const existing = await lstat(file)
        if (!existing.isFile() || !existing.size) throw e
      }
      return file
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
  return { enabled, authorized, command, ui, saveExport, serverConfig }
}
