import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import {
  clientPaths,
  inspectMcpClients,
  installMcpClient,
  mergeCodexToml,
  mergeMcpJson,
  type McpServerConfig,
} from './mcp-clients.ts'

const home = mkdtempSync(join(process.cwd(), '.muxu-mcp-clients-'))
after(() => rmSync(home, { recursive: true, force: true }))

const sample: McpServerConfig = {
  command: 'C:\\Program Files\\MuxuStudio\\StudioService.exe',
  args: ['--mcp'],
  env: { MUXU_AUTOMATION_DIR: 'C:\\Users\\demo\\AppData\\Local\\MuxuStudio\\Automation' },
}

test('mergeCodexToml updates muxu section cleanly while preserving unrelated sections', () => {
  const initial = [
    'model = "o3"',
    '',
    '[mcp_servers.other]',
    'command = "other"',
    '',
    '[mcp_servers.muxu]',
    'command = "old"',
    'args = ["--mcp"]',
    '[mcp_servers.muxu.env]',
    'MUXU_AUTOMATION_DIR = "old"',
    '',
    '[features]',
    'foo = true',
    '',
  ].join('\n')
  const merged = mergeCodexToml(initial, sample)
  assert.match(merged, /model = "o3"/)
  assert.match(merged, /\[mcp_servers\.other\]/)
  assert.match(merged, /\[features\]\nfoo = true/)
  assert.doesNotMatch(merged, /command = "old"/)
  assert.equal(merged.match(/\[mcp_servers\.muxu\]/g)?.length, 1)
  assert.match(merged, /StudioService\.exe/)
})

test('mergeMcpJson preserves existing settings and other servers and rejects invalid root', () => {
  const initial = JSON.stringify(
    {
      security: { auth: { selectedType: 'gemini-api-key' } },
      hooks: { BeforeAgent: [] },
      mcpServers: { existing: { command: 'echo', args: ['hi'] } },
    },
    null,
    2,
  )
  const merged = JSON.parse(mergeMcpJson(initial, sample))
  assert.deepEqual(merged.security, { auth: { selectedType: 'gemini-api-key' } })
  assert.deepEqual(merged.hooks, { BeforeAgent: [] })
  assert.deepEqual(merged.mcpServers.existing, { command: 'echo', args: ['hi'] })
  assert.deepEqual(merged.mcpServers.muxu, sample)
  assert.throws(() => mergeMcpJson('[]', sample), /不是对象/)
  assert.throws(() => mergeMcpJson('{"mcpServers": []}', sample), /mcpServers/)
})

test('installMcpClient writes Codex, Gemini CLI and Antigravity configs + skills and inspects status', async () => {
  // Pre-seed Gemini CLI settings with hooks so we verify non-destructive merge.
  const geminiDir = join(home, '.gemini')
  mkdirSync(geminiDir, { recursive: true })
  writeFileSync(join(geminiDir, 'settings.json'), JSON.stringify({ model: { name: 'gemini-2.5-pro' } }), 'utf8')

  const before = await inspectMcpClients(home)
  assert.equal(before.codex.configured, false)
  assert.equal(before.gemini.configured, false)
  assert.equal(before.antigravity.configured, false)

  const skill = '---\nname: muxu-director\n---\n# 幕序导演\n'
  for (const client of ['codex', 'gemini', 'antigravity'] as const) {
    const res = await installMcpClient({ client, config: sample, skillContent: skill, home })
    const paths = clientPaths(client, home)
    assert.equal(res.configPath, paths.configPath)
    assert.equal(res.skillPath, paths.skillPath)
    assert.equal(readFileSync(paths.skillPath, 'utf8'), skill)
  }

  const afterStatus = await inspectMcpClients(home)
  assert.equal(afterStatus.codex.configured, true)
  assert.equal(afterStatus.codex.skillInstalled, true)
  assert.equal(afterStatus.gemini.configured, true)
  assert.equal(afterStatus.gemini.skillInstalled, true)
  assert.equal(afterStatus.antigravity.configured, true)
  assert.equal(afterStatus.antigravity.skillInstalled, true)

  const geminiJson = JSON.parse(readFileSync(clientPaths('gemini', home).configPath, 'utf8'))
  assert.deepEqual(geminiJson.model, { name: 'gemini-2.5-pro' })
  assert.deepEqual(geminiJson.mcpServers.muxu, sample)

  const agyJson = JSON.parse(readFileSync(clientPaths('antigravity', home).configPath, 'utf8'))
  assert.deepEqual(agyJson.mcpServers.muxu, sample)
})
