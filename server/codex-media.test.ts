import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { codexImage, codexImageAvailable } from './codex-media.ts'

// A disposable home and a local executable exercise login status, arguments,
// JSONL and PNG pickup. Tests never access the installed CLI or a model.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const reference = { mime_type: 'image/png', data: png }
const brief = '主角夜行\n--model private /auth @preview & echo private'

async function sandbox(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'codex-image-test-'))
  for (const [key, value] of Object.entries({
    CODEX_HOME: home,
    CODEX_API_KEY: 'private',
    OPENAI_API_KEY: 'private',
  })) {
    const old = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
  t.after(() => rm(home, { force: true, recursive: true, maxRetries: 3 }))
  return home
}

function fake(turn = '', feature = 'image_generation   stable  true', mode = 'Logged in using ChatGPT') {
  const script = [
    "const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');",
    "const home=process.env.CODEX_HOME,args=process.argv.slice(1),input=fs.readFileSync(0,'utf8');",
    'assert.equal(process.env.OPENAI_API_KEY,undefined);assert.equal(process.env.CODEX_API_KEY,undefined);',
    "if(args.join(' ')==='features list'){assert.equal(input,'');fs.appendFileSync(path.join(home,'features'),'1');console.log(" +
      JSON.stringify(feature) +
      ');process.exit(0)}',
    "if(args.join(' ')==='login status'){assert.equal(input,'');console.error(fs.existsSync(path.join(home,'key-mode'))?'Logged in using an API key':" +
      JSON.stringify(mode) +
      ');process.exit(0)}',
    "assert.equal(args[0],'exec');fs.writeFileSync(path.join(home,'cwd'),process.cwd());",
    turn,
  ].join('\n')
  return { exe: process.execPath, args: ['--input-type=commonjs', '-e', script, '--'] }
}

test('Codex 只接受 ChatGPT 登录和已启用的原生图片能力，合并并发探测并支持刷新', async (t) => {
  const home = await sandbox(t)
  const cmd = fake()
  const first = codexImageAvailable(cmd)
  assert.equal(first, codexImageAvailable(cmd))
  assert.equal(await first, true)
  assert.equal(codexImageAvailable(cmd), first)
  assert.equal(await codexImageAvailable(cmd, true), true)
  assert.equal(await readFile(join(home, 'features'), 'utf8'), '11')
  assert.equal(await codexImageAvailable(fake('', 'defer_image_generation stable true')), false)
  assert.equal(
    await codexImageAvailable(
      fake('', 'image_generation stable false\nimage_generation_animation stable true'),
    ),
    false,
  )
  assert.equal(await codexImageAvailable(fake('', undefined, 'Logged in using an API key')), false)
  assert.equal(existsSync(join(home, 'cwd')), false)
})

test('Codex 复用前重新确认登录，切换到 API Key、无效素材或取消操作不会发起生成', async (t) => {
  const home = await sandbox(t)
  const cmd = fake()
  assert.equal(await codexImageAvailable(cmd), true)
  await writeFile(join(home, 'key-mode'), '')
  const signal = AbortSignal.timeout(8000)
  await assert.rejects(codexImage(cmd, brief, [], '9:16', signal), /ChatGPT/)
  await assert.rejects(
    codexImage(cmd, brief, [{ ...reference, mime_type: 'video/mp4' }], '9:16', signal),
    /参考图/,
  )
  await assert.rejects(codexImage(cmd, brief, [], '9:16', AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(existsSync(join(home, 'cwd')), false)
})

function generator(scenario: string) {
  return fake(
    [
      'const scenario=' + JSON.stringify(scenario) + ';',
      "const id='0199a213-81c0-7800-8aa1-bbab2a035a53';",
      "assert.ok(args.includes('--json')&&args.includes('--ephemeral')&&args.includes('--ignore-user-config'));",
      "assert.ok(args.includes('read-only')); assert.equal(args[args.indexOf('--enable')+1],'image_generation');",
      "for(const key of ['shell_tool','unified_exec','apps','plugins','hooks','multi_agent','browser_use','view_image','computer_use'])assert.equal(args[args.indexOf(key)-1],'--disable');",
      "assert.equal(args.at(-1),'-');assert.doesNotMatch(args.join(' '),/private|preview/);",
      "assert.equal(args[args.indexOf('--image')+1],'reference-0.png');",
      "const bytes=fs.readFileSync('reference-0.png');assert.equal(bytes.toString('base64')," +
        JSON.stringify(png) +
        ');',
      "const task=JSON.parse(input.split('\\n').at(-1));assert.equal(task.aspect_ratio,'9:16');",
      'assert.equal(task.description,' + JSON.stringify(brief) + ');',
      'const emit=data=>console.log(JSON.stringify(data));',
      "const dir=scenario==='cwd'?path.join(process.cwd(),'generated_images'):path.join(home,'generated_images',scenario==='other'?id+'x':id);",
      "fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'call_123.png');",
      "fs.writeFileSync(file,scenario==='corrupt'?bytes.subarray(0,bytes.length-5):bytes);",
      "if(scenario==='old')fs.utimesSync(file,1,1);",
      "if(scenario==='link')fs.linkSync(file,path.join(home,'outside'));",
      "emit({type:'thread.started',thread_id:scenario==='path'?'../'+id:id});",
      "emit({type:'turn.started'});if(scenario==='duplicate')emit({type:'thread.started',thread_id:id});",
      "emit({type:'item.completed',item:{type:'tool_call',tool:scenario==='text'?'other':'image_generation'}});",
      "emit({type:'item.completed',item:{type:'agent_message',text:'private '+file}});",
      "if(scenario!=='partial')emit({type:scenario==='failed'?'turn.failed':'turn.completed'});",
      "if(scenario==='exit')process.exitCode=1;",
    ].join('\n'),
  )
}

test('Codex 只读会话使用临时参考图，提取官方生成目录和隔离工作区的单次 PNG', async (t) => {
  const home = await sandbox(t)
  for (const route of ['thread', 'cwd']) {
    const image = await codexImage(generator(route), brief, [reference], '9:16', AbortSignal.timeout(8000))
    assert.equal(image, 'data:image/png;base64,' + png)
    assert.equal(existsSync(await readFile(join(home, 'cwd'), 'utf8')), false)
  }
})

test('Codex 拒绝过期、损坏、链接、越界、串会话、失败及未完成结果，不回显文件或日志', async (t) => {
  // A new home per case avoids accidentally picking up another fixture.
  for (const route of [
    'old',
    'corrupt',
    'link',
    'path',
    'other',
    'text',
    'duplicate',
    'failed',
    'partial',
    'exit',
  ]) {
    await t.test(route, async (t) => {
      await sandbox(t)
      await assert.rejects(
        codexImage(generator(route), brief, [reference], '9:16', AbortSignal.timeout(8000)),
        (e: Error) => e.message.includes('未收到本次 Codex') && !/private|codex-image-test/.test(e.message),
      )
    })
  }
})

test('Codex 输出脱敏后的图片额度提示', async (t) => {
  await sandbox(t)
  // Codex can end with exit code 0 and turn.completed when the image service
  // rejected an individual tool call. Such a turn has no image.
  const cmd = fake(
    "console.error('private HTTP 429 rate_limit');console.log(JSON.stringify({type:'turn.completed'}));",
  )
  await assert.rejects(
    codexImage(cmd, brief, [], '1:1', AbortSignal.timeout(8000)),
    (e: Error) => e.message.includes('额度') && !e.message.includes('private'),
  )
})
