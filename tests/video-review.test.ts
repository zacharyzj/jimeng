import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject, presets } from '../src/project.ts'
import { canReview, reviewVideo } from '../src/videoReview.ts'
import type { Provider, Shot } from '../src/types.ts'

const sheet = 'data:image/jpeg;base64,/9j/2Q=='
const signal = new AbortController().signal
const review = { summary: '脚步看不清', issues: ['2 秒时肩上的背包穿模'], suggestion: '固定背包带。' }

function setup(director: Provider = 'codex') {
  const shot: Shot = {
    id: 's1',
    scene: '私有场景',
    characters: ['私有人名'],
    seconds: 4,
    dialogue: '私有对白',
    description: '负重朝前走',
    camera: '平视跟拍',
    direction: {
      frame: '私有首帧',
      motion: 'Follow the walking subject.',
      key: '私有缓存',
      provider: 'demo',
    },
    firstFrame: '私有图片',
    quality: { width: 480, height: 480, duration: 4, samples: 12, warnings: ['私有检测记录'] },
  }
  const p = makeProject({
    title: '私有剧名',
    prompt: '私有构想',
    audience: '',
    style: presets[0],
    ratio: '9:16',
    agents: { director, writer: 'codex', analyst: 'gemini' },
    references: [{ type: 'image', name: '私有附件', data: '私有图片' }],
    episodes: [{ title: '', outline: '', body: '私有剧本', shots: [shot] }],
  })
  p.memory = '私有记忆'
  p.agentOptions = {
    director: { model: 'director-model', effort: 'high' },
    writer: { model: '私有编剧模型' },
  }
  return { p, shot }
}

test('只允许当前分镜导演为 Codex 或 Gemini 的项目，服务不支持或联图无效时不发请求', async (t) => {
  const { mock } = t.mock.method(globalThis, 'fetch', async () => assert.fail('不应发送请求'))
  for (const provider of ['demo', 'antigravity', 'harness', 'deepseek'] as const) {
    const { p, shot } = setup(provider)
    assert.equal(canReview(p), false)
    await assert.rejects(reviewVideo(p, shot, sheet, signal), /Codex.*Gemini/)
  }
  const { p, shot } = setup()
  for (const bad of [
    '',
    'data:image/png;base64,abc=',
    'https://example.invalid/image.jpg',
    sheet + ' 其它内容',
  ])
    await assert.rejects(reviewVideo(p, shot, bad, signal), /JPEG/)
  assert.equal(mock.callCount(), 0)
})

test('Codex 仅接收当前动作、导演运动提示与一张 JPEG，保留模型和思考强度', async (t) => {
  const { p, shot } = setup()
  assert.ok(canReview(p))
  const { mock } = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/text')
    assert.equal(init.signal, signal)
    const { prompt, ...options } = JSON.parse(String(init.body))
    assert.deepEqual(options, {
      directorReview: true,
      provider: 'codex',
      model: 'director-model',
      effort: 'high',
      refs: [{ type: 'image', name: '镜头抽帧', data: sheet }],
    })
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)), {
      action: '负重朝前走。平视跟拍',
      motion: shot.direction!.motion,
    })
    assert.doesNotMatch(prompt, /私有|data:image/)
    for (const word of [
      '脸部',
      '漂移',
      '重心',
      '负重',
      '脚步滑行',
      '地砖',
      '人数',
      '穿模',
      '脚步看不清',
      '不保证',
      '抽帧',
    ])
      assert.ok(prompt.includes(word), word)
    return Response.json({ value: JSON.stringify({ ...review, summary: ' 脚步看不清 ' }) })
  })
  assert.deepEqual(await reviewVideo(p, shot, sheet, signal), { ...review, provider: 'codex' })
  assert.equal(mock.callCount(), 1)
})

test('Gemini 使用自定义动作，兼容缺少导演结果的旧镜头及空疑点列表', async (t) => {
  const { p, shot } = setup('gemini')
  assert.ok(canReview(p))
  shot.direction = undefined
  shot.videoPrompt = ' 改为低机位原地停留 '
  const response = { summary: '只拍到上半身，脚步看不清。', issues: [], suggestion: '' }
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    const { prompt, provider } = JSON.parse(String(init.body))
    assert.equal(provider, 'gemini')
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)), { action: '改为低机位原地停留' })
    assert.doesNotMatch(prompt, /平视跟拍|负重朝前走/)
    return Response.json({ value: JSON.stringify(response) })
  })
  assert.deepEqual(await reviewVideo(p, shot, sheet, signal), { ...response, provider: 'gemini' })
})

test('严格拒绝多余说明、缺少字段、空摘要、非字符串疑点和伪造服务标识', async (t) => {
  const { p, shot } = setup()
  const invalid = [
    '说明 ' + JSON.stringify(review),
    'null',
    '{}',
    ...[
      { summary: ' ' },
      { suggestion: null },
      { issues: '无' },
      { issues: [' '] },
      { issues: [1] },
      { provider: 'gemini' },
    ].map((part) => JSON.stringify({ ...review, ...part })),
  ]
  let index = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json({ value: invalid[index++] }))
  for (const _ of invalid) await assert.rejects(reviewVideo(p, shot, sheet, signal), /JSON|格式/)
  assert.equal(index, invalid.length)
})

test('复核失败原样报错，取消后不再接收迟到的结果', async (t) => {
  const { p, shot } = setup()
  const control = new AbortController()
  const { mock } = t.mock.method(globalThis, 'fetch', async () => {
    if (!control.signal.aborted) control.abort()
    return Response.json({ value: JSON.stringify(review) })
  })
  await assert.rejects(reviewVideo(p, shot, sheet, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(reviewVideo(p, shot, sheet, control.signal), { name: 'AbortError' })
  assert.equal(mock.callCount(), 1)
  mock.mockImplementation(async () => Response.json({ error: '分镜导演未接入' }, { status: 400 }))
  await assert.rejects(reviewVideo(p, shot, sheet, signal), /分镜导演未接入/)
  assert.equal(mock.callCount(), 2)
})
