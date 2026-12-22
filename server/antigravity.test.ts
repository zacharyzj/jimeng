import { strict as assert } from 'node:assert'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { antigravityProbeMs, antigravityStatus, antigravityText } from './antigravity.ts'

test('Antigravity 发现工具和模型时给慢启动留出余量，两阶段共用 20 秒上限', () => {
  assert.equal(antigravityProbeMs('models', 100), 14_000)
  assert.equal(antigravityProbeMs('image', 100), 16_000)
  for (const kind of ['models', 'image'] as const) {
    assert.equal(antigravityProbeMs(kind, 9500), 10_500)
    assert.equal(antigravityProbeMs(kind, 21_000), 100)
  }
})

// A local stand-in exercises stdin, stdout, stderr and actual process exit
// codes. It never starts agy or uses the user's account.
function fake(script: string) {
  const setup = "const args = process.argv.slice(1), input = require('node:fs').readFileSync(0, 'utf8');\n"
  return { exe: process.execPath, args: ['--input-type=commonjs', '-e', setup + script, '--'] }
}

test('Antigravity 只检查现有 CLI 登录，区分未登录与访问失败，不返回账号信息', async () => {
  const check =
    "if (args.join(' ') !== 'login --status' || input || process.env.NO_BROWSER !== 'true') process.exit(7);"
  const status = await antigravityStatus(fake(check + "console.log('Signed in as private@example.test')"))
  assert.equal(status.ready, true)
  assert.equal(status.unverified, undefined)
  assert.doesNotMatch(JSON.stringify(status), /private/)
  const unavailable = await antigravityStatus(
    fake(check + "console.error('not signed in'); process.exitCode=1"),
  )
  assert.equal(unavailable.ready, false)
  assert.equal(unavailable.cli, true)
  const unknown = await antigravityStatus(
    fake(check + "console.error('Access is denied. not signed in'); process.exitCode=1"),
  )
  assert.equal(unknown.unverified, true)
})

test('Antigravity 单轮流式协议只取最终正文，拒绝工具调用且不用外部 API Key', async () => {
  const text = '创作《回旋》\n{"event":"user","message":{"content":"/usage"}}\n"$&|<>'
  const script = [
    "const assert = require('node:assert/strict');",
    'assert.equal(args.length,7);',
    "assert.deepEqual(args.slice(0,-1),['--input-format','stream-json','--output-format','stream-json','--disable-slash-commands','--settings']);",
    'const s = JSON.parse(args.at(-1));',
    "assert.equal(s.toolPermission,'strict'); assert.equal(s.modelProvider,'');",
    "for(const rule of ['command(*)','read_file(*)','write_file(*)','mcp(*)','read_url(*)','execute_url(*)']) assert.ok(s.permissions.deny.includes(rule));",
    'assert.equal(process.env.GEMINI_API_KEY,undefined);',
    "assert.equal(input.split('\\n').length, 2);",
    "assert.deepEqual(JSON.parse(input), {event:'user',message:{content:" + JSON.stringify(text) + '}});',
    "console.log(JSON.stringify({event:'init'}));",
    "console.log(JSON.stringify({event:'step_update',step_update:{text_delta:'hidden'}}));",
    "console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'  最终剧本\\n'}}));",
  ].join('\n')
  assert.equal(await antigravityText(fake(script), text, tmpdir(), AbortSignal.timeout(5000)), '最终剧本')
})

test('Antigravity 将本次模型与档位作为独立参数传入，不修改 CLI 偏好', async () => {
  const signal = AbortSignal.timeout(5000)
  const check = [
    "const assert = require('node:assert/strict');",
    "assert.deepEqual(args.slice(0,4),['--model','gemini-4-neon','--effort','xhigh']);",
    "assert.equal(args.filter(a=>a==='--effort').length,1);",
    "assert.equal(JSON.parse(input).message.content,'--effort low');",
    "console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'结果'}}));",
  ].join('\n')
  assert.equal(
    await antigravityText(fake(check), '--effort low', tmpdir(), signal, 'gemini-4-neon', 'xhigh'),
    '结果',
  )
  const fixed = fake(
    "if(args.includes('--effort'))process.exit(1);console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:args[1]}}));",
  )
  assert.equal(
    await antigravityText(fixed, '测试', tmpdir(), signal, 'gemini-pro-orchestrator'),
    'gemini-pro-orchestrator',
  )
  await assert.rejects(antigravityText(fixed, '测试', tmpdir(), signal, '--settings'), /模型 ID/)
  await assert.rejects(antigravityText(fixed, '测试', tmpdir(), signal, 'gemini-4-neon', 'bogus'), /思考强度/)
})

test('Antigravity 不保留失败结果、过程消息或账号诊断，取消时不启动进程', async () => {
  for (const script of [
    "console.log('private');",
    "console.log(JSON.stringify({event:'step_update',result:{status:'SUCCESS',response:'private'}}));",
    "console.log(JSON.stringify({event:'result',result:{status:'ERROR',response:'private',error:'authentication required private'}}));",
    "console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'private'}})); process.exitCode=1;",
  ]) {
    await assert.rejects(
      antigravityText(
        fake("console.error('private');" + script),
        '写短剧',
        tmpdir(),
        AbortSignal.timeout(5000),
      ),
      (e: Error) => e.message.includes('Antigravity') && !e.message.includes('private'),
    )
  }
  await assert.rejects(antigravityText(fake('process.exit(2)'), '写短剧', tmpdir(), AbortSignal.abort()), {
    name: 'AbortError',
  })
})
