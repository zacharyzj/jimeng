import assert from 'node:assert/strict'
import test from 'node:test'
import { directActing, splitSentences } from '../src/actingDirector.ts'
import { makeProject, presets } from '../src/project.ts'
import type { Shot } from '../src/types.ts'

function fixture() {
  const shot: Shot = {
    id: 'two',
    scene: '城门',
    characters: ['杨宁', '小凌'],
    description: '掩门低语',
    camera: '近景',
    expectation: '说完后松手',
    voiceDirection: '先惊后怕',
    dialogue: '杨宁：别动！有人来了。',
    firstFrame: '禁止发送图片',
    seconds: 4,
  }
  const adjacent = (id: string, expectation: string) => ({
    ...shot,
    id,
    expectation,
    dialogue: '禁止发送邻镜台词',
  })
  const p = makeProject({
    title: '禁止发送片名',
    prompt: '禁止发送设定',
    audience: '',
    ratio: '9:16',
    style: presets[1],
    agents: { director: 'codex', writer: 'deepseek', analyst: 'demo' },
    episodes: [
      {
        title: '',
        body: '禁止发送剧本',
        outline: '',
        shots: [adjacent('one', '刚听到脚步'), shot, adjacent('three', '等脚步走远')],
      },
    ],
    references: [{ name: '禁止发送附件', type: 'text', data: '禁止发送附件' }],
  })
  p.memory = '禁止发送记忆'
  p.agentOptions = {
    director: { model: 'director-x', effort: 'high' },
    writer: { model: '禁止发送编剧模型' },
  }
  p.assets = ['杨宁', '小凌'].map((name) => ({
    id: name,
    kind: 'character',
    name,
    variant: '',
    description: '年轻，禁止发送服装',
    image: '禁止发送图片',
    episodes: [1],
  }))
  p.characterVoices = {
    杨宁: { kind: 'preset', voice: 'Vivian', acting: '老年女声，低沉有力。' },
    小凌: {
      kind: 'reference',
      authorized: true,
      id: '禁止发送标记',
      text: '禁止发送录音原文',
      label: '禁止发送录音名',
      audio: new Blob(['禁止发送录音']),
    },
  }
  const lines = splitSentences([
    { name: '杨 宁', text: '别动！有人来了。', offscreen: false, note: '【英文字幕：禁止发送字幕】（轻声）' },
  ])
  return { p, shot, lines, signal: new AbortController().signal }
}

test('逐句拆分保留标点、角色、画外音及已选音色', () => {
  const a = { name: '阿宁', text: '“是你？！”等我……别走。', offscreen: false, voice: 'Serena' }
  const b = { name: '', text: 'Wait 2.5 seconds. Go!', offscreen: true, voice: 'Vivian' }
  const empty = { ...a, text: '   ' }
  assert.deepEqual(splitSentences([a, empty, b]), [
    { ...a, text: '“是你？！”' },
    { ...a, text: '等我……别走。' },
    { ...b, text: 'Wait 2.5 seconds.' },
    { ...b, text: 'Go!' },
  ])
})

test('仅发送本镜台词和表演相关信息，角色声线优先于外观年龄，指令按原句顺序返回', async (t) => {
  const { p, shot, lines, signal } = fixture()
  const input = [...lines, { name: '小凌', text: '是我。', offscreen: true }]
  const expected = ['低声短喝', '轻声收尾', '接住话头']
  const { mock } = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/text')
    assert.equal(init.signal, signal)
    const { prompt, ...request } = JSON.parse(String(init.body))
    assert.deepEqual(request, { provider: 'codex', model: 'director-x', effort: 'high', refs: [] })
    assert.doesNotMatch(prompt, /禁止发送/)
    const brief = JSON.parse(prompt.split('\n').at(-1))
    assert.deepEqual([brief.before, brief.after], ['刚听到脚步', '等脚步走远'])
    assert.equal(brief.voiceDirection, '先惊后怕')
    assert.deepEqual(brief.lines, [
      {
        id: 1,
        name: '杨 宁',
        text: '别动！',
        note: '（轻声）',
        offscreen: false,
        acting: '老年女声，低沉有力。',
      },
      {
        id: 2,
        name: '杨 宁',
        text: '有人来了。',
        note: '（轻声）',
        offscreen: false,
        acting: '老年女声，低沉有力。',
      },
      { id: 3, name: '小凌', text: '是我。', offscreen: true, age: '年轻' },
    ])
    return Response.json({
      value: JSON.stringify({ lines: expected.map((instruct, i) => ({ id: i + 1, instruct })) }),
    })
  })
  const snapshot = structuredClone(input)
  assert.deepEqual(await directActing(p, shot, input, signal), [
    '老年女声，低沉有力。低声短喝',
    '老年女声，低沉有力。轻声收尾',
    '接住话头',
  ])
  assert.deepEqual(input, snapshot)
  assert.equal(mock.callCount(), 1)
})

test('拒绝断句错配、重排、改写、过长或空指令，不改用其他模型', async (t) => {
  const { p, shot, lines, signal } = fixture()
  const a = { id: 1, instruct: '低声短喝' }
  const b = { id: 2, instruct: '轻声收尾' }
  const invalid = [
    '{',
    'null',
    JSON.stringify({ lines: [a, b], text: '改词' }),
    ...[
      [a],
      [a, b, b],
      [a, a],
      [b, a],
      [a, null],
      [a, { ...b, text: '改词' }],
      [a, { ...b, instruct: ' ' }],
      [a, { ...b, instruct: '急'.repeat(241) }],
    ].map((lines) => JSON.stringify({ lines })),
  ]
  let value = ''
  const { mock } = t.mock.method(globalThis, 'fetch', async () => Response.json({ value }))
  for (value of invalid)
    await assert.rejects(directActing(p, shot, lines, signal), /导演生成逐句表演指令失败/)
  assert.equal(mock.callCount(), invalid.length)
})

test('空镜、离线导演和已取消请求不联网，临时声线可覆盖默认绑定', async (t) => {
  const { p, shot, lines, signal } = fixture()
  t.mock.method(globalThis, 'fetch', async () => assert.fail('不得联网'))
  assert.deepEqual(await directActing(p, shot, [], signal), [])
  await assert.rejects(directActing(p, shot, lines, AbortSignal.abort()), { name: 'AbortError' })
  p.agents.director = 'demo'
  const directions = await directActing(p, shot, lines, signal, { '杨 宁': '柔和女声' })
  assert.equal(directions.length, 2)
  for (const d of directions) assert.match(d, /^柔和女声。.*先惊后怕/)
})
