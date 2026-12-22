import { strict as assert } from 'node:assert'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cliCatalog } from './cli-catalog.ts'
import { antigravityStatus } from './antigravity.ts'

function fake(script: string) {
  const prologue =
    "const args=process.argv.slice(1).join(' ');const fs=require('node:fs');if(fs.readFileSync(0,'utf8')!=='')process.exit(1);"
  return { exe: process.execPath, args: ['--input-type=commonjs', '-e', prologue + script, '--'] }
}

test('Codex 只显示可选模型及真实档位，忽略隐藏项、重复项和原始指令', async () => {
  const models = [
    {
      slug: 'gpt-6.3-astra',
      display_name: 'GPT-6.3-Astra',
      visibility: 'list',
      supported_reasoning_levels: [
        { effort: 'high' },
        { effort: 'high' },
        { effort: 'low' },
        { effort: 'max' },
        { effort: 'ultra' },
        { effort: 'persistent' },
        { effort: 'private' },
      ],
      instructions: 'private',
    },
    { slug: 'hidden', visibility: 'hide' },
    { slug: 'gpt-6.3-astra' },
    { slug: '--config' },
    { slug: 'fixed', display_name: 'private@example.com' },
  ]
  const cmd = fake(
    "if(args!=='debug models')process.exit(1);console.log(" +
      JSON.stringify(JSON.stringify({ models })) +
      ')',
  )
  assert.deepEqual(await cliCatalog('codex', cmd), [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'high', 'max', 'ultra', 'persistent'] },
    { id: 'fixed', label: 'fixed', efforts: [] },
  ])
})

test('旧版 Codex 仅降级读取指定模型目录，缓存损坏时返回空列表', async (t) => {
  const home = await mkdtemp(join(tmpdir(), '模型目录-'))
  const before = process.env.CODEX_HOME
  process.env.CODEX_HOME = home
  t.after(async () => {
    if (before === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = before
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const file = join(home, 'models_cache.json')
  const cmd = fake("console.error('unsupported');process.exit(2)")
  await writeFile(
    file,
    JSON.stringify({ models: [{ slug: 'cached', supported_reasoning_levels: [{ effort: 'medium' }] }] }),
  )
  assert.deepEqual(await cliCatalog('codex', cmd), [{ id: 'cached', label: 'cached', efforts: ['medium'] }])
  await writeFile(file, '{')
  assert.deepEqual(await cliCatalog('codex', cmd, true), [])
  assert.deepEqual(await cliCatalog('codex', undefined), [])
})

test('Antigravity 按已登录账号目录折叠同系列，固定模型不提供强度，刷新共享探测并绕过缓存', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), '模型探测-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const calls = join(dir, 'calls')
  const output = [
    'gemini-4-neon-xhigh\tGemini Neon (XHigh)',
    'gemini-4-neon-low\tGemini Neon (Low)',
    'gemini-4-neon-low\tGemini Neon (Low)',
    'gemini-pro-orchestrator\tOrchestrator (Carbon)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
    'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
    'Warning: private',
  ].join('\r\n')
  const cmd = fake(
    'fs.appendFileSync(' +
      JSON.stringify(calls) +
      ',args+"\\n");' +
      "if(args==='login --status')process.exit(0);if(args!=='models')process.exit(1);console.log(" +
      JSON.stringify(output) +
      ')',
  )
  const first = cliCatalog('antigravity', cmd)
  assert.equal(first, cliCatalog('antigravity', cmd, true))
  assert.ok((await antigravityStatus(cmd)).ready)
  assert.deepEqual(await first, [
    { id: 'gemini-4-neon', label: 'Gemini Neon', efforts: ['low', 'xhigh'] },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)', efforts: [] },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [] },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['medium'] },
  ])
  assert.equal(first, cliCatalog('antigravity', cmd))
  await cliCatalog('antigravity', cmd, true)
  assert.equal(await readFile(calls, 'utf8'), 'login --status\nmodels\nlogin --status\nmodels\n')
})

test('未登录时不运行 agy models 或打开交互登录', async () => {
  const cmd = fake("if(args==='login --status')process.exit(1);console.log('never-run\\tNever Run')")
  assert.deepEqual(await cliCatalog('antigravity', cmd), [])
})
