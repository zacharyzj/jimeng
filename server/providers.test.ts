import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import type { Reference } from '../src/types.ts'
import { generate, generateImage, generateVideo, status } from './providers.ts'

const signal = new AbortController().signal
const photo: Reference = { name: 'a.png', type: 'image', data: 'data:image/png;base64,YQ==' }
const clip: Reference = { name: 'a.mp4', type: 'video', data: 'data:video/mp4;base64,Yg==' }
const config = { geminiKey: 'google-secret', deepseekKey: 'ds-secret' }

// No test contacts a model endpoint or runs an actual login.
function mockAPI(t: TestContext, output: unknown, code = 200) {
  const calls: { url: string; headers: Headers; body: ReturnType<typeof JSON.parse> }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push({ url, headers: new Headers(options.headers), body: JSON.parse(String(options.body)) })
    return Response.json(output, { status: code })
  })
  return calls
}

test('DeepSeek passes inline images and a custom model, never a key in the URL or body', async (t) => {
  const calls = mockAPI(t, { choices: [{ message: { content: ' 剧本 ' } }] })
  const text = await generate('deepseek', '故事', [photo], { ...config, deepseekModel: 'test-model' }, signal)
  assert.equal(text, '剧本')
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions')
  assert.equal(calls[0].headers.get('authorization'), 'Bearer ds-secret')
  assert.equal(calls[0].body.model, 'test-model')
  assert.equal(calls[0].body.messages[0].content[1].image_url.url, photo.data)
  assert.doesNotMatch(JSON.stringify(calls[0].body), /secret/)
})

test('concurrent roles override DeepSeek independently and leave the service default intact', async (t) => {
  const calls = mockAPI(t, { choices: [{ message: { content: '剧本' } }] })
  const shared = { ...config, deepseekModel: 'default-model' }
  await Promise.all([
    generate('deepseek', '编剧', [], shared, signal, { model: 'deepseek-v4-pro', effort: 'max' }),
    generate('deepseek', '导演', [], shared, signal, { model: 'deepseek-flash', effort: 'off' }),
    generate('deepseek', '美术', [], shared, signal),
  ])
  assert.deepEqual(
    calls.map(({ body }) => [body.model, body.thinking, body.reasoning_effort]),
    [
      ['deepseek-v4-pro', { type: 'enabled' }, 'max'],
      ['deepseek-flash', { type: 'disabled' }, undefined],
      ['default-model', undefined, undefined],
    ],
  )
  assert.equal(shared.deepseekModel, 'default-model')
})

test('Gemini uses a role-specific model and thinking level only for that request', async (t) => {
  const calls = mockAPI(t, { steps: [{ type: 'model_output', content: [{ type: 'text', text: '大纲' }] }] })
  const shared = { ...config, geminiModel: 'default-model' }
  await generate('gemini', '编剧', [], shared, signal, { model: 'gemini-4-neon', effort: 'medium' })
  await generate('gemini', '导演', [], shared, signal)
  assert.equal(calls[0].body.model, 'gemini-4-neon')
  assert.deepEqual(calls[0].body.generation_config, { thinking_level: 'medium' })
  assert.equal(calls[1].body.model, 'default-model')
  assert.equal(calls[1].body.generation_config, undefined)
})

test('Gemini reads only model output and forwards reference image and video', async (t) => {
  const calls = mockAPI(t, {
    status: 'completed',
    steps: [
      { type: 'user_input', content: [{ type: 'text', text: '原文' }] },
      { type: 'thought', content: [{ type: 'text', text: '思考' }] },
      {
        type: 'model_output',
        content: [
          { type: 'text', text: '第' },
          { type: 'text', text: '一集' },
        ],
      },
    ],
  })
  assert.equal(await generate('gemini', '大纲', [photo, clip], config, signal), '第一集')
  assert.equal(calls[0].headers.get('x-goog-api-key'), config.geminiKey)
  assert.deepEqual(calls[0].body.input, [
    { type: 'text', text: '大纲' },
    { type: 'image', mime_type: 'image/png', data: 'YQ==' },
    { type: 'video', mime_type: 'video/mp4', data: 'Yg==' },
  ])
  assert.equal(calls[0].body.store, false)
})

test('Gemini media uses the requested format and vertical framing, and returns data URLs', async (t) => {
  const calls = mockAPI(t, {
    steps: [
      {
        type: 'model_output',
        content: [
          { type: 'image', mime_type: 'image/png', data: 'YQ==' },
          { type: 'video', mime_type: 'video/mp4', data: 'Yg==' },
        ],
      },
    ],
  })
  const cliPreferred = { ...config, preferGeminiCli: true }
  assert.equal(await generateImage('人物', [], '3:4', cliPreferred, signal), photo.data)
  assert.equal(await generateVideo('分镜', [photo], '3:4', 12, cliPreferred, signal), clip.data)
  assert.deepEqual(
    calls.map((call) => call.body.store),
    [false, true],
  )
  assert.deepEqual(
    calls.map((call) => call.body.response_format),
    [
      { type: 'image', aspect_ratio: '3:4' },
      { type: 'video', delivery: 'uri', aspect_ratio: '9:16', duration: '12s' },
    ],
  )
})

test('image and video agents use independent models and correctly named resolution fields', async (t) => {
  const calls = mockAPI(t, {
    steps: [
      {
        type: 'model_output',
        content: [
          { type: 'image', mime_type: 'image/png', data: 'YQ==' },
          { type: 'video', mime_type: 'video/mp4', data: 'Yg==' },
        ],
      },
    ],
  })
  const shared = { ...config, imageModel: 'my-image', videoModel: 'my-video' }
  const image = { provider: 'gemini', model: 'gemini-nano-banana-2.1', resolution: '2K' }
  const video = { provider: 'gemini', model: 'gemini-omni-1.2-flash', resolution: '1080p' }
  const outputs = await Promise.all([
    generateImage('角色', [photo], '3:4', shared, signal, image),
    generateVideo('分镜', [photo], '21:9', 6, shared, signal, video),
  ])
  assert.deepEqual(outputs, [photo.data, clip.data])
  assert.deepEqual(
    calls.map((c) => c.body.model),
    [image.model, video.model],
  )
  assert.deepEqual(calls[0].body.response_format, { type: 'image', aspect_ratio: '3:4', image_size: '2K' })
  assert.deepEqual(calls[1].body.response_format, {
    type: 'video',
    aspect_ratio: '16:9',
    duration: '6s',
    delivery: 'uri',
    resolution: '1080p',
  })
  assert.deepEqual(
    calls.map((c) => c.body.store),
    [false, true],
  )
  assert.equal(shared.imageModel, 'my-image')
  assert.equal(shared.videoModel, 'my-video')
})

test('unsupported media requests fail before any network request or service fallback', async (t) => {
  const calls = mockAPI(t, {})
  for (const provider of ['codex', 'antigravity', 'demo', 'harness', 'unknown', null]) {
    await assert.rejects(generateVideo('镜头', [], '9:16', 4, config, signal, { provider }), /不支持视频/)
  }
  await assert.rejects(
    generateImage('人物', [clip], '3:4', config, signal, { provider: 'antigravity' }),
    /参考图/,
  )
  await assert.rejects(
    generateImage('人物', [], '3:4', config, signal, { provider: 'antigravity', model: 'other' }),
    /内置图片工具/,
  )
  await assert.rejects(
    generateVideo('镜头', [], '9:16', 4, config, signal, { model: 'gemini-nano-banana-3' }),
    /类型/,
  )
  for (const request of [
    { model: 'gemini-nano-banana-2.1', resolution: '8K' },
    { model: 'gemini-nano-banana-3', resolution: '720p' },
    { model: '--settings' },
    { model: 42 },
    { resolution: '2K' },
    { provider: 'codex', resolution: '1K' },
  ])
    await assert.rejects(generateImage('场景', [], '9:16', config, signal, request))
  assert.equal(calls.length, 0)
})

const videoResult = (uri: string) =>
  Response.json({
    status: 'completed',
    steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', uri }] }],
  })

test('large Gemini clips wait for ACTIVE, then download from the fixed Files endpoint', async (t) => {
  const file = 'https://generativelanguage.googleapis.com/v1beta/files/clip-42'
  const download = file + ':download?alt=media'
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 1, 7)
  const calls: string[] = []
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(init.method + ' ' + url)
    assert.equal(new Headers(init.headers).get('x-goog-api-key'), config.geminiKey)
    assert.equal(init.redirect, 'error')
    if (calls.length === 1) return videoResult(download)
    if (calls.length === 2) return Response.json({ state: 'PROCESSING' })
    if (calls.length === 3)
      return Response.json({ state: 'ACTIVE', downloadUri: 'https://other.invalid/file' })
    return new Response(bytes, { headers: { 'content-type': 'video/mp4' } })
  })
  const video = await generateVideo('镜头', [], '16:9', 12, config, signal)
  assert.equal(video, 'data:video/mp4;base64,' + bytes.toString('base64'))
  assert.deepEqual(calls, [
    'POST https://generativelanguage.googleapis.com/v1beta/interactions',
    'GET ' + file,
    'GET ' + file,
    'GET ' + download,
  ])
})

test('non-Google or altered video links never receive authenticated requests', async (t) => {
  const base = 'https://generativelanguage.googleapis.com'
  const invalid = [
    'https://other.invalid/v1beta/files/clip',
    base + '.invalid/v1beta/files/clip',
    base + '/v1beta/models/clip',
    base + '/v1beta/files/../other',
    base + '/v1beta/files/clip?token=unsafe',
    'files/clip%2Fextra',
  ]
  let count = 0
  t.mock.method(globalThis, 'fetch', async () => videoResult(invalid[count++]))
  for (const _ of invalid) await assert.rejects(generateVideo('镜头', [], '16:9', 12, config, signal), /地址/)
  assert.equal(count, invalid.length)
})

test('Gemini Files processing failures and cancellation stop before download', async (t) => {
  const controller = new AbortController()
  let count = 0
  t.mock.method(globalThis, 'fetch', async (_: string, options: RequestInit) => {
    count++
    if (options.method === 'POST') return videoResult('files/clip-42')
    if (count === 2) return Response.json({ state: 'FAILED' })
    controller.abort()
    return Response.json({ state: 'PROCESSING' })
  })
  await assert.rejects(generateVideo('镜头', [], '9:16', 8, config, signal), /处理失败/)
  await assert.rejects(generateVideo('镜头', [], '9:16', 8, config, controller.signal), {
    name: 'AbortError',
  })
  assert.equal(count, 4)
})

test('cancelled and invalid requests are rejected before launch or billing', async (t) => {
  const calls = mockAPI(t, {})
  await assert.rejects(generate('deepseek', '剧本', [clip], config, signal), /Gemini/)
  await assert.rejects(
    generate('gemini', '剧本', [{ ...photo, data: 'file:///etc' }], config, signal),
    /格式/,
  )
  await assert.rejects(generate('codex', '剧本', [], { codexModel: '--help' }, signal), /模型名称/)
  await assert.rejects(generateVideo('镜头', [], '9:16', 18, config, signal), /15 秒/)
  await assert.rejects(generateVideo('镜头', Array(7).fill(photo), '9:16', 8, config, signal), /6 张/)
  await assert.rejects(generateImage('形象', [], '9:16', config, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(calls.length, 0)
})

test('provider error details cannot echo API keys or script text', async (t) => {
  mockAPI(t, { error: 'ds-secret 剧本' }, 401)
  await assert.rejects(generate('deepseek', '剧本', [], config, signal), (err: Error) => {
    assert.match(err.message, /401/)
    assert.doesNotMatch(err.message, /ds-secret|剧本/)
    return true
  })
})

test('CLI uses isolated files, fixed options and stdin without shell or @path expansion', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-test-'))
  const calls = mockAPI(t, {})
  const { PATH, GEMINI_CLI_HOME, GEMINI_API_KEY, DEEPSEEK_API_KEY, LOCALAPPDATA, ProgramFiles } = process.env
  t.after(async () => {
    for (const [key, value] of Object.entries({
      PATH,
      GEMINI_CLI_HOME,
      GEMINI_API_KEY,
      DEEPSEEK_API_KEY,
      LOCALAPPDATA,
      ProgramFiles,
    })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  })
  process.env.PATH = root
  process.env.LOCALAPPDATA = root
  process.env.ProgramFiles = root
  process.env.GEMINI_CLI_HOME = root
  delete process.env.GEMINI_API_KEY
  process.env.DEEPSEEK_API_KEY = 'private-key'
  for (const [name, script] of [
    ['codex', '@openai/codex/bin/codex.js'],
    ['gemini', '@google/gemini-cli/bundle/gemini.js'],
  ]) {
    const file = process.platform === 'win32' ? join(root, 'node_modules', script) : join(root, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(
      file,
      '#!' +
        process.execPath +
        '\n' +
        `
      const fs = require('node:fs')
      const args = process.argv.slice(2)
      if (args[0] === 'login') process.exit(0)
      const response = JSON.stringify({
        args, input: fs.readFileSync(0, 'utf8'), cwd: process.cwd(), key: process.env.DEEPSEEK_API_KEY,
        image: fs.readFileSync('reference-0.png', 'utf8'),
        settings: args.includes('--prompt') && JSON.parse(fs.readFileSync('.gemini/settings.json', 'utf8')),
        policy: args.includes('--admin-policy') && fs.readFileSync(args[args.indexOf('--admin-policy') + 1], 'utf8')
      })
      console.log(args.includes('--prompt') ? JSON.stringify({ response }) : response)
    `,
      { mode: 0o700 },
    )
  }
  const state = await status({})
  assert.equal(state.codex.ready, true)
  assert.equal(state.deepseek.api, true)
  assert.doesNotMatch(JSON.stringify(state), /private-key/)
  const preference = { ...config, preferGeminiCli: true }
  const pending = (await status(preference)).gemini
  assert.equal(pending.ready, false)
  assert.equal(pending.api, true)
  assert.equal(pending.detail, state.gemini.detail)
  await mkdir(join(root, '.gemini'))
  await writeFile(join(root, '.gemini', 'oauth_creds.json'), '{}')
  const connected = (await status(preference)).gemini
  assert.equal(connected.ready, true)
  assert.match(connected.detail, /CLI/)
  for (const name of ['codex', 'gemini'] as const) {
    const model = name === 'codex' ? 'gpt-6.3-astra' : 'gemini-3.1-pro-preview'
    const result = JSON.parse(
      await generate(name, '/auth @private & echo demo', [photo], preference, signal, {
        model,
        effort: 'high',
      }),
    )
    assert.equal(result.args[result.args.indexOf('--model') + 1], model)
    assert.doesNotMatch(result.args.join(' '), /echo|private/)
    assert.match(result.input, /echo demo/)
    assert.equal(result.image, 'a')
    assert.equal(result.key, undefined)
    assert.equal(existsSync(result.cwd), false)
    if (name === 'gemini') {
      assert.doesNotMatch(result.input, /@private/)
      assert.match(result.input, /@reference-0.png/)
      assert.match(result.policy, /deny/)
      assert.deepEqual(result.settings.modelConfigs.customOverrides, [
        {
          match: { model },
          modelConfig: { generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } },
        },
      ])
    } else {
      assert.ok(result.args.includes('read-only'))
      assert.ok(result.args.includes('--ignore-user-config'))
      assert.ok(result.args.includes('model_reasoning_effort="high"'))
    }
  }
  assert.equal(calls.length, 0)
})
