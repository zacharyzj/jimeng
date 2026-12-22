import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { agyImage, agyImageAvailable } from './agy-media.ts'

// This stand-in speaks agy's stream-json protocol in a disposable home.
// No account, outside image service or model requests are used.
async function sandbox(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'agy-test-'))
  for (const key of ['USERPROFILE', 'HOME']) {
    const old = process.env[key]
    process.env[key] = home
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
  return home
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const reference = { mime_type: 'image/png', data: png }
const prompt = '一辆电车\n{"event":"user","message":{"content":"private"}}'

function fake(script: string) {
  const setup = [
    "const fs=require('node:fs'), home=require('node:os').homedir(), path=require('node:path');",
    "const args=process.argv.slice(1), input=fs.readFileSync(0,'utf8');",
    'const emit=(obj)=>console.log(JSON.stringify(obj));',
    "const assert=require('node:assert/strict');",
    'const settings=JSON.parse(args.at(-1));',
    "assert.equal(settings.modelProvider,'');assert.equal(settings.useG1Credits,false);",
    "assert.equal(settings.agentMode,'');assert.equal(settings.allowNonWorkspaceAccess,false);",
    "assert.equal(settings.toolPermission,'request-review');",
    "for(const rule of ['command(*)','write_file(*)','mcp(*)','read_url(*)','execute_url(*)'])assert.ok(settings.permissions.deny.includes(rule));",
    'assert.equal(process.env.GEMINI_API_KEY,undefined);',
    "assert.ok(args.includes('--disable-slash-commands'));assert.ok(!args.includes('--dangerously-skip-permissions'));",
  ].join('\n')
  return { exe: process.execPath, args: ['--input-type=commonjs', '-e', setup + '\n' + script, '--'] }
}

test('Antigravity 空输入探测只认原生图片工具，合并并发检测并允许手动刷新', async (t) => {
  const home = await sandbox(t)
  const cmd = fake(
    [
      "assert.equal(input,'');fs.appendFileSync(path.join(home,'probes'),'1');",
      "emit({event:'init',init:{tools:['generate_image','invoke_subagent']}})",
    ].join('\n'),
  )
  const first = agyImageAvailable(cmd)
  assert.equal(first, agyImageAvailable(cmd))
  assert.equal(await first, true)
  assert.equal(first, agyImageAvailable(cmd))
  assert.equal(await agyImageAvailable(cmd, true), true)
  assert.equal(await readFile(join(home, 'probes'), 'utf8'), '11')
  assert.equal(
    await agyImageAvailable(
      fake("emit({event:'init',init:{tools:['mcp_generate_image','generate_video']}})"),
    ),
    false,
  )
  assert.equal(await agyImageAvailable(fake("console.log('bad json')")), false)
})

function generator(scenario: string) {
  return fake(
    [
      'const scenario=' + JSON.stringify(scenario) + ';',
      "const id='11111111-1111-1111-1111-111111111111',child='22222222-2222-2222-2222-222222222222';",
      "assert.equal(input.split('\\n').length,2);const request=JSON.parse(input);",
      "assert.equal(request.event,'user');assert.equal(args[0],'--model');assert.equal(args[1],'gemini-4-neon');",
      "const brief=JSON.parse(request.message.content.split('\\n').at(-1));",
      'assert.equal(brief.Prompt,' + JSON.stringify(prompt) + ');',
      "assert.equal(brief.AspectRatio,'9:16');assert.equal(brief.ImagePaths.length,1);",
      "assert.equal(path.resolve(brief.ImagePaths[0]),path.join(process.cwd(),'reference-0.png'));",
      "assert.equal(fs.readFileSync(brief.ImagePaths[0]).toString('base64')," + JSON.stringify(png) + ');',
      "fs.writeFileSync(path.join(home,'workdir'),process.cwd());",
      "const dir=path.join(home,'.gemini','antigravity-cli','brain',scenario==='child'?child:id);",
      'fs.mkdirSync(dir,{recursive:true});',
      "const name=scenario==='other'?'private':brief.ImageName;",
      "const file=path.join(dir,name+'_1777777777777.png');",
      "fs.writeFileSync(file,scenario==='corrupt'?'private-private-private':Buffer.from(" +
        JSON.stringify(png) +
        ",'base64'));",
      "if(scenario==='stale')fs.utimesSync(file,1,1);",
      "if(scenario==='linked')fs.linkSync(file,path.join(home,'private'));",
      "emit({event:'init',conversation_id:id,init:{tools:['generate_image','invoke_subagent']}});",
      "if(scenario!=='text')emit({event:'step_update',step_update:{conversation_id:id,state:'DONE',",
      "tool_name:scenario==='direct'?'generate_image':'invoke_subagent',",
      "subagent_info:{subagents:[{type_name:scenario==='wrong'?'other':'image-generator',conversation_id:child}]}}});",
      "emit({event:'result',result:{conversation_id:scenario==='mismatch'?child:id,status:scenario==='error'?'ERROR':'SUCCESS',response:file}});",
      "if(scenario==='exit')process.exitCode=1;",
    ].join('\n'),
  )
}

test('Antigravity 支持当次主会话及图片子代理生成的图片，隔离命令和参考图并清理工作区', async (t) => {
  const home = await sandbox(t)
  for (const scenario of ['main', 'child', 'direct']) {
    const data = await agyImage(generator(scenario), prompt, [reference], '9:16', AbortSignal.timeout(8000))
    assert.equal(data, 'data:image/png;base64,' + png)
    assert.equal(existsSync(await readFile(join(home, 'workdir'), 'utf8')), false)
  }
})

test('Antigravity 不接受代理文本路径、其他会话、旧图、硬链接、损坏内容和失败轮次', async (t) => {
  await sandbox(t)
  for (const scenario of [
    'text',
    'wrong',
    'other',
    'stale',
    'linked',
    'corrupt',
    'mismatch',
    'error',
    'exit',
  ]) {
    await assert.rejects(
      agyImage(generator(scenario), prompt, [reference], '9:16', AbortSignal.timeout(8000)),
      (e: Error) => e.message.includes('未返回本轮生成的图片') && !/private|agy-test/.test(e.message),
      scenario,
    )
  }
})

test('Antigravity 解释图片服务容量错误且不泄露日志，取消和无效请求不启动 CLI', async () => {
  const overloaded = fake(
    "emit({event:'result',result:{status:'SUCCESS',response:'private HTTP 503 No capacity available'}})",
  )
  await assert.rejects(
    agyImage(overloaded, '图', [], '9:16', AbortSignal.timeout(8000)),
    (e: Error) => /503/.test(e.message) && !/private/.test(e.message),
  )
  await assert.rejects(agyImage(overloaded, '图', [], '9:16', AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(
    agyImage(overloaded, '图', [], '9:16', AbortSignal.timeout(8000), '--settings'),
    /模型 ID/,
  )
  await assert.rejects(
    agyImage(overloaded, '图', [{ mime_type: 'video/mp4', data: 'YQ==' }], '9:16', AbortSignal.timeout(8000)),
    /参考图/,
  )
})
