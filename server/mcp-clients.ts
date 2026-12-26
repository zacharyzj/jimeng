import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const mcpClients = ['codex', 'gemini', 'antigravity'] as const
export type McpClient = (typeof mcpClients)[number]
export type McpServerConfig = {
  command: string
  args: string[]
  env?: Record<string, string>
}

export function clientPaths(client: McpClient, home = homedir()) {
  if (client === 'codex') {
    return {
      label: 'Codex',
      configPath: join(home, '.codex', 'config.toml'),
      skillPath: join(home, '.codex', 'skills', 'muxu-director', 'SKILL.md'),
      format: 'toml' as const,
    }
  }
  if (client === 'gemini') {
    return {
      label: 'Gemini CLI',
      configPath: join(home, '.gemini', 'settings.json'),
      skillPath: join(home, '.gemini', 'skills', 'muxu-director', 'SKILL.md'),
      format: 'json' as const,
    }
  }
  return {
    label: 'Antigravity (agy)',
    configPath: join(home, '.gemini', 'config', 'mcp_config.json'),
    skillPath: join(home, '.gemini', 'config', 'skills', 'muxu-director', 'SKILL.md'),
    format: 'json' as const,
  }
}

export function codexTomlBlock(config: McpServerConfig) {
  const lines = [
    '[mcp_servers.muxu]',
    'command = ' + JSON.stringify(config.command),
    'args = ' + JSON.stringify(config.args),
  ]
  if (config.env && Object.keys(config.env).length) {
    lines.push('[mcp_servers.muxu.env]')
    for (const [key, value] of Object.entries(config.env)) {
      lines.push(key + ' = ' + JSON.stringify(value))
    }
  }
  return lines.join('\n')
}

export function mergeCodexToml(existing: string, config: McpServerConfig) {
  const lines = existing.replace(/\r\n/g, '\n').split('\n')
  const kept: string[] = []
  let skipping = false
  for (const line of lines) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/)
    if (header) {
      const name = header[1].trim()
      skipping = name === 'mcp_servers.muxu' || name.startsWith('mcp_servers.muxu.')
      if (skipping) continue
    }
    if (!skipping) kept.push(line)
  }
  const head = kept.join('\n').trimEnd()
  const block = codexTomlBlock(config)
  return (head ? head + '\n\n' : '') + block + '\n'
}

export function mergeMcpJson(existing: string, config: McpServerConfig) {
  let root: Record<string, unknown> = {}
  if (existing.trim()) {
    const parsed = JSON.parse(existing)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw Error('现有 JSON 配置文件格式不是对象，已停止写入以避免覆盖。')
    root = parsed as Record<string, unknown>
  }
  const currentServers = root.mcpServers
  if (
    currentServers !== undefined &&
    (!currentServers || typeof currentServers !== 'object' || Array.isArray(currentServers))
  ) {
    throw Error('现有配置中的 mcpServers 不是对象，已停止写入。')
  }
  const entry: McpServerConfig = {
    command: config.command,
    args: [...config.args],
    ...(config.env && Object.keys(config.env).length ? { env: { ...config.env } } : {}),
  }
  const next = {
    ...root,
    mcpServers: {
      ...((currentServers as Record<string, unknown> | undefined) ?? {}),
      muxu: entry,
    },
  }
  return JSON.stringify(next, null, 2) + '\n'
}

async function safeWriteFile(file: string, content: string) {
  await mkdir(dirname(file), { recursive: true })
  try {
    const st = await lstat(file)
    if (st.isSymbolicLink() || !st.isFile()) throw Error('目标配置路径不是普通文件：' + file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    await rename(tmp, file)
  } catch (e) {
    await unlink(tmp).catch(() => {})
    throw e
  }
}

export async function installMcpClient(options: {
  client: McpClient
  config: McpServerConfig
  skillContent?: string
  home?: string
}) {
  const { client, config, skillContent, home = homedir() } = options
  if (!mcpClients.includes(client)) throw Error('不支持的 MCP 客户端类型。')
  const info = clientPaths(client, home)
  const existing = await readFile(info.configPath, 'utf8').catch((e) => {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw e
  })
  const merged =
    info.format === 'toml' ? mergeCodexToml(existing, config) : mergeMcpJson(existing, config)
  await safeWriteFile(info.configPath, merged)
  let skillInstalled = false
  if (skillContent?.trim()) {
    await safeWriteFile(info.skillPath, skillContent.endsWith('\n') ? skillContent : skillContent + '\n')
    skillInstalled = true
  }
  return {
    client,
    label: info.label,
    configPath: info.configPath,
    skillPath: skillInstalled ? info.skillPath : undefined,
  }
}

export async function inspectMcpClients(home = homedir()) {
  const out: Record<McpClient, { configured: boolean; skillInstalled: boolean; configPath: string }> = {
    codex: { configured: false, skillInstalled: false, configPath: '' },
    gemini: { configured: false, skillInstalled: false, configPath: '' },
    antigravity: { configured: false, skillInstalled: false, configPath: '' },
  }
  for (const client of mcpClients) {
    const info = clientPaths(client, home)
    const raw = await readFile(info.configPath, 'utf8').catch(() => '')
    let configured = false
    if (raw.trim()) {
      if (info.format === 'toml') configured = /^\s*\[mcp_servers\.muxu\]/m.test(raw)
      else {
        try {
          const parsed = JSON.parse(raw)
          configured = !!parsed?.mcpServers?.muxu
        } catch {
          configured = false
        }
      }
    }
    const skillInstalled = await lstat(info.skillPath)
      .then((s) => s.isFile())
      .catch(() => false)
    out[client] = { configured, skillInstalled, configPath: info.configPath }
  }
  return out
}
