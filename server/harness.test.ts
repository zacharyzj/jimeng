import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { harnessArgs, harnessStatus, harnessText } from './harness.ts'
import { findCLI } from './cli.ts'
import { generate } from './providers.ts'

const fixture = [
  "const fs=require('node:fs'), assert=require('node:assert/strict'), args=process.argv.slice(1);",
  "const stdin=fs.readFileSync(0, 'utf8');",
  "assert.deepEqual(args.slice(0,3),['--profile','headless','--patch']);",
  "assert.deepEqual(args.slice(4),['--permission-mode','read-only','--approval-policy','never','-']);",
  "const rows=JSON.parse(fs.readFileSync(args[3],'utf8')), row=id=>rows.find(r=>r.id===id);",
  "for(const id of ['credentials','authorization','deepseek-account']) assert.equal(row(id).disabled,false);",
  "assert.equal(row('agent-default-model').config.provider,'deepseek-account');",
  "assert.equal(row('session-title-llm').disabled,true);",
  'assert.equal(process.env.DEEPSEEK_API_KEY,undefined);',
  "assert.equal(process.env.DSH_TELEMETRY_DISABLED,'1');",
  "assert.equal(process.env.NO_BROWSER,'true');",
].join('\n')
function fake(code: string) {
  return { exe: process.execPath, args: ['--input-type=commonjs', '-e', fixture + '\n' + code, '--'] }
}

test('Harness 启动时只查本机状态，区分登录、未登录与不兼容，不把账户信息返回给前端', async () => {
  const probe =
    "assert.equal(row('headless-runner').disabled,true); assert.equal(stdin,''); console.error('private');"
  const loggedIn = await harnessStatus(fake(probe + "console.log('MUXU_DSH:credential-stored')"))
  assert.equal(loggedIn.ready, true)
  const signedOut = await harnessStatus(fake(probe + "console.log('MUXU_DSH:signed-out')"))
  assert.equal(signedOut.ready, false)
  assert.ok(!signedOut.unverified)
  const unknown = await harnessStatus(fake("console.log('private');process.exitCode=1"))
  assert.equal(unknown.unverified, true)
  assert.doesNotMatch(JSON.stringify([loggedIn, signedOut, unknown]), /private/i)
})

test('Harness 只从 stdin 读取文本，未登录、取消与异常退出不返回日志或中间结果', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), '幕序 测试-'))
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }))
  const signal = AbortSignal.timeout(8000)
  const value = '请写《未来的秋天》\n--help & $HOME @demo'
  const cmd = fake(
    "assert.ok(!args.join(' ').includes('秋天'));assert.equal(stdin," +
      JSON.stringify(value) +
      ");assert.ok(row('headless-runner').inject.includes('muxuTextOnly')); console.error('private');console.log('  剧本正文  ')",
  )
  assert.equal(await harnessText(cmd, value, cwd, signal), '剧本正文')
  const rows = JSON.parse(await readFile(join(cwd, 'studio.yml'), 'utf8'))
  assert.deepEqual(rows.find((r: { id: string }) => r.id === 'agent-default-model').config, {
    provider: 'deepseek-account',
    model: 'deepseek-flash',
  })
  assert.equal(
    rows.find((r: { id: string }) => r.id === 'session-persistence-jsonl').config.root,
    join(cwd, 'sessions'),
  )
  assert.equal(existsSync(join(cwd, 'auth.json')), false)
  await assert.rejects(
    harnessText(fake("console.error('MUXU_DSH:signed-out');process.exitCode=1"), value, cwd, signal),
    /登录账号/,
  )
  await assert.rejects(
    harnessText(fake("console.log('private');process.exitCode=1"), value, cwd, signal),
    (e: Error) => !e.message.includes('private'),
  )
  await assert.rejects(harnessText(cmd, value, cwd, AbortSignal.abort()), { name: 'AbortError' })
})

test('Harness 每次生成使用独立账号模型和思考强度，重置为默认时不沿用上一轮设置', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), '幕序 分工-'))
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }))
  const cmd = fake("console.log(JSON.stringify(row('agent-default-model').config))")
  for (const [model, effort] of [
    ['deepseek-v4-pro', 'max'],
    ['deepseek-flash', 'off'],
    ['deepseek-v4-pro', 'low'],
    ['deepseek-flash', 'high'],
    ['deepseek-v4-pro', ''],
  ]) {
    const result = await harnessText(cmd, '写作', cwd, AbortSignal.timeout(4000), model, effort)
    assert.deepEqual(JSON.parse(result), {
      provider: 'deepseek-account',
      model,
      ...(effort ? { reasoningEffort: effort } : {}),
    })
  }
  await assert.rejects(
    harnessText(
      fake("console.error('MUXU_DSH:selection-mismatch');process.exitCode=1"),
      '写作',
      cwd,
      AbortSignal.timeout(4000),
      'deepseek-v4-pro',
      'max',
    ),
    /模型或思考强度/,
  )
})

test('Harness 仅在账号路由和无工具保护就绪后允许启动文字任务', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), '幕序 保护-'))
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }))
  await harnessArgs(cwd, false, 'deepseek-v4-pro', 'max')
  const rows = JSON.parse(await readFile(join(cwd, 'studio.yml'), 'utf8'))
  const expected = rows.find((r: { insert?: unknown[] }) => r.insert).insert[0].config
  assert.deepEqual(expected, {
    provider: 'deepseek-account',
    model: 'deepseek-v4-pro',
    reasoningEffort: 'max',
  })
  const plugin = await import(pathToFileURL(join(cwd, 'studio.mjs')).href)
  const called: string[] = []
  let guard: () => string = () => ''
  const ctx = {
    deepseekAccount: { getState: async () => ({ status: 'credential-stored' }) },
    agentDefaultModel: { currentSelection: () => ({ ...expected, provider: 'deepseek-official' }) },
    get: () => () => called.push('exit'),
    provide: (key: string) => called.push(key),
    tools: {
      guard: (deny: () => string) => {
        guard = deny
        called.push('guard')
      },
    },
    on: () => {},
  }
  const diagnostics = t.mock.method(process.stderr, 'write', () => true)
  await plugin.apply(ctx, expected)
  ctx.agentDefaultModel.currentSelection = () => ({ ...expected, model: 'deepseek-flash' })
  await plugin.apply(ctx, expected)
  ctx.agentDefaultModel.currentSelection = () => ({ ...expected, reasoningEffort: 'high' })
  await plugin.apply(ctx, expected)
  ctx.agentDefaultModel.currentSelection = () => expected
  await plugin.apply(ctx, expected)
  assert.equal(diagnostics.mock.callCount(), 3)
  diagnostics.mock.restore()
  assert.deepEqual(called, ['exit', 'exit', 'exit', 'guard', 'muxuTextOnly'])
  assert.ok(guard())
})

test(
  'Windows 可直接发现 DeepSeek Harness 桌面自带的 dsh 和本地 agy，无需修改 PATH',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const local = await mkdtemp(join(tmpdir(), '幕序 应用-'))
    const before = { LOCALAPPDATA: process.env.LOCALAPPDATA, PATH: process.env.PATH }
    t.after(async () => {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      await rm(local, { recursive: true, force: true, maxRetries: 3 })
    })
    process.env.LOCALAPPDATA = local
    process.env.PATH = ''
    const root = join(local, 'Programs', 'DeepSeek Harness')
    const bin = join(root, 'resources/runtime/cli/bin')
    await mkdir(bin, { recursive: true })
    await mkdir(join(local, 'agy/bin'), { recursive: true })
    for (const name of [
      join(root, 'DeepSeek Harness.exe'),
      join(root, 'resources/app.asar'),
      join(bin, 'dsh.cmd'),
      join(local, 'agy/bin/agy.exe'),
    ])
      await writeFile(name, '')
    const command = findCLI('harness')
    assert.equal(command?.env?.ELECTRON_RUN_AS_NODE, '1')
    assert.equal(command?.exe, join(root, 'DeepSeek Harness.exe'))
    assert.equal(
      command?.args[1],
      join(root, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'),
    )
    assert.equal(findCLI('antigravity')?.exe, join(local, 'agy/bin/agy.exe'))
  },
)

test('两种本机文字 CLI 在启动前拒绝意外提交的非文本素材', async () => {
  for (const provider of ['antigravity', 'harness'] as const) {
    await assert.rejects(
      generate(
        provider,
        '创作',
        [{ type: 'image', name: '示例.jpg', data: 'data:image/jpeg;base64,YQ==' }],
        {},
        AbortSignal.timeout(4000),
      ),
      /仅接收文字/,
    )
  }
})
