import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { installMcpClient, mcpClients } from '../server/mcp-clients.ts'

const { values } = parseArgs({
  options: {
    client: { type: 'string', default: 'all' },
    'no-skill': { type: 'boolean', default: false },
    dir: { type: 'string' },
    command: { type: 'string' },
  },
})

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const automationDir =
  values.dir ||
  process.env.MUXU_AUTOMATION_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'MuxuStudio', 'Automation')

const command = values.command || process.execPath
const args = values.command ? ['--mcp'] : [join(root, 'server', 'index.ts'), '--mcp']
const config = {
  command,
  args,
  env: { MUXU_AUTOMATION_DIR: resolve(automationDir) },
}
const skillContent = values['no-skill']
  ? undefined
  : await readFile(join(root, 'skills', 'muxu-director', 'SKILL.md'), 'utf8')

const targets =
  values.client === 'all'
    ? [...mcpClients]
    : values.client
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
        .map((s) => (s === 'agy' ? 'antigravity' : s))

for (const client of targets) {
  if (!mcpClients.includes(client)) {
    throw Error(`不支持的客户端 "${client}"，可选：codex、gemini、antigravity（或 agy）、all。`)
  }
  const result = await installMcpClient({ client, config, skillContent })
  console.log(
    `[OK] ${result.label}: 已写入 MCP 配置 -> ${result.configPath}` +
      (result.skillPath ? `，已安装导演 Skill -> ${result.skillPath}` : ''),
  )
}
