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
  await assert.rejects(
    reviewVideo(p, shot, sheet, signal, undefined, undefined, 'https://example.invalid/face'),
    /JPEG/,
  )
  for (const bad of [
    '',
    'data:image/png;base64,abc=',
    'https://example.invalid/image.jpg',
    sheet + ' 其它内容',
  ])
    await assert.rejects(reviewVideo(p, shot, bad, signal), /JPEG/)
  assert.equal(mock.callCount(), 0)
})

test('面部联图有明确图号，不抢占口型时码的第二张联图，也不带角色卡与额外资料', async (t) => {
  const { p, shot } = voiced()
  const face = 'data:image/jpeg;base64,/9j/AQ=='
  const sent: { prompt: string; refs: { name: string; data: string }[] }[] = []
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    return Response.json({ value: JSON.stringify(review) })
  })
  await reviewVideo(p, shot, sheet, signal, undefined, undefined, face)
  await reviewVideo(p, shot, sheet, signal, sheet, undefined, face)
  await reviewVideo(p, shot, sheet, signal, undefined, undefined, null)
  const first = JSON.parse(sent[0].prompt.split('\n').at(-1)!)
  assert.equal(first.faceSheet, 2)
  assert.equal(first.lipCheckpoints, undefined)
  const second = JSON.parse(sent[1].prompt.split('\n').at(-1)!)
  assert.equal(second.faceSheet, 3)
  assert.equal(second.lipCheckpoints.length, 2)
  assert.deepEqual(
    sent[1].refs.map((r) => r.name),
    ['镜头抽帧', '接镜与事件边界', '本镜前排面部对照'],
  )
  assert.equal(sent[0].refs[1].data, face)
  assert.equal(sent[1].refs[2].data, face)
  assert.equal(sent[2].refs.length, 1)
  assert.equal(JSON.parse(sent[2].prompt.split('\n').at(-1)!).faceSheet, undefined)
  for (const keyword of [
    '眨眼',
    '刻意低头',
    '眯眼',
    '五官漂移',
    '手部',
    '接触受力',
    '底部',
    '错位闯入者',
    '同一人',
  ])
    assert.ok(sent[0].prompt.includes(keyword), keyword)
  assert.doesNotMatch(JSON.stringify(sent), /私有图片|私有附件|私有剧本|私有场景|私有检测记录/)
})

test('单次闭眼和未给出对照时刻的漂移不触发返工，跨帧证据与独立受力问题保留原分类', async (t) => {
  const { p, shot } = setup()
  const examples = [
    ['pose', '1.47 s 短暂闭眼，下一格睁开', 'uncertain'],
    ['pose', '0.05 s、0.05 s、8.0 s 眯眼', 'uncertain'],
    ['pose', '0.05 s、0.06 s、0.07 s 眯眼', 'uncertain'],
    ['identity', '1.21 s 至 2.12 s 眼距漂移', 'uncertain'],
    ['identity', '1.47 s 右侧演员五官漂移', 'uncertain'],
    ['pose', '左前排 0.05 s、0.76 s、1.47 s 均眯眼挤成缝', 'reject'],
    ['identity', '右前排从 0.05 秒到 1.47 秒眼距突变，五官漂移', 'reject'],
    ['identity', '1.47 s 下沿闯入半截人物', 'reject'],
    ['action', '1.47 s 手部脱离轿杠，轿身悬空', 'reject'],
  ]
  let i = 0
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      value: JSON.stringify({
        ...review,
        verdict: 'reject',
        issueKind: examples[i][0],
        issues: [examples[i][1]],
      }),
    }),
  )
  for (const [issueKind, _, expected] of examples) {
    const result = await reviewVideo(p, shot, sheet, signal)
    assert.equal(result.verdict, expected)
    assert.equal(result.issueKind, expected === 'reject' ? issueKind : undefined)
    i++
  }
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

function voiced() {
  const { p, shot } = setup()
  shot.characters = ['甲', '乙']
  shot.dubbing = {
    text: '等！等！',
    voice: 'test',
    audio: new Blob(['audio']),
    narration: false,
    timeline: [
      {
        name: '甲',
        text: '等！等！',
        offscreen: false,
        start: 0.2,
        end: 2.3,
        phrases: [
          { start: 0.2, end: 0.9 },
          { start: 1.3, end: 2.3 },
        ],
      },
    ],
  }
  return { p, shot }
}
test('导演根据发声时间复核漏说第二声、闭嘴过早、尾音后仍张嘴和错人', async (t) => {
  const { p, shot } = voiced()
  const during = [1.5, 1.8, 2.1],
    after = [2.39, 2.86]
  let kind = 'open'
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    const { prompt, refs } = JSON.parse(String(init.body))
    assert.equal(refs.length, 2)
    const data = JSON.parse(prompt.split('\n').at(-1))
    assert.deepEqual(data.lipCheckpoints[1], {
      speaker: '甲',
      start: 1.3,
      end: 2.3,
      before: [1.15],
      during,
      after,
    })
    assert.equal(data.audio, undefined)
    return Response.json({
      value: JSON.stringify({
        ...review,
        summary: '第二声口型有误。',
        issues: ['甲的第二声与画面不符'],
        verdict: 'reject',
        issueKind: 'lip',
        lip: { kind, index: 2, samples: kind === 'open' ? after : during },
      }),
    })
  })
  for (kind of ['open', 'missed', 'early', 'wrong']) {
    const result = await reviewVideo(p, shot, sheet, signal, sheet)
    assert.equal(result.verdict, 'reject')
    assert.equal(result.issueKind, 'lip')
    assert.deepEqual(result.lip, {
      kind,
      start: 1.3,
      end: 2.3,
      speaker: '甲',
      samples: kind === 'open' ? after : during,
    })
  }
})

test('缺图、错时间、相邻发声间隔过短、单人错位误报或伪造编号均不触发口型返工', async (t) => {
  const { p, shot } = voiced()
  shot.characters = ['甲']
  const lips = [
    undefined,
    { kind: 'open', index: 2, samples: [2.39] },
    { kind: 'open', index: 1, samples: [0.99, 1.26] },
    { kind: 'wrong', index: 2, samples: [1.5, 1.8, 2.1] },
    { kind: 'missed', index: 2, samples: [1.5, 1.8, 1.8] },
    { kind: 'missed', index: 3, samples: [1.5, 1.8, 2.1] },
    { kind: 'open', index: 2, samples: [2.39, 2.86] },
  ]
  let i = 0
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      value: JSON.stringify({ ...review, issueKind: 'lip', verdict: 'reject', lip: lips[i] }),
    }),
  )
  for (; i < lips.length; i++) {
    const result = await reviewVideo(p, shot, sheet, signal, i === lips.length - 1 ? undefined : sheet)
    assert.equal(result.verdict, 'uncertain')
    assert.equal(result.lip, undefined)
    assert.equal(result.issueKind, undefined)
    assert.match(result.summary, /证据不足/)
  }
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
