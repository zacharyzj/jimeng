import assert from 'node:assert/strict'
import test from 'node:test'
import { directContinuous } from '../src/continuousDirector.ts'
import { makeProject, presets } from '../src/project.ts'
import type { Shot } from '../src/types.ts'

function fixture() {
  const first: Shot = {
    id: 's1',
    seconds: 3,
    characters: ['杨宁', '小凌'],
    scene: '山门',
    camera: '近景',
    description: '俯身逼问',
    expectation: '听到动静',
    voiceDirection: '杨宁：先急后轻；小凌：隐藏表演',
    dialogue: '杨宁：先别走！听。小凌：隐藏词句。',
    firstFrame: '隐藏图像',
  }
  const other = {
    ...first,
    id: 's2',
    description: '隐藏画面',
    expectation: '对方转身',
    dialogue: '小凌：隐藏回应。',
  }
  const last = {
    ...first,
    id: 's3',
    description: '抬起头',
    voiceDirection: '压低声音',
    dialogue: '杨宁：还有人？',
  }
  const p = makeProject({
    title: '隐藏标题',
    prompt: '隐藏主题',
    audience: '',
    ratio: '9:16',
    style: presets[0],
    agents: { director: 'codex', writer: 'harness', analyst: 'demo' },
    episodes: [{ title: '', outline: '', body: '隐藏剧本', shots: [first, other, last] }],
    references: [{ name: '隐藏附件', type: 'text', data: '隐藏参考' }],
  })
  p.memory = '隐藏记忆'
  p.agentOptions = { director: { model: 'test-director', effort: 'high' }, writer: { model: '隐藏编剧' } }
  p.characterVoices = {
    杨宁: { kind: 'preset', voice: 'Serena', design: true, acting: '年长女声，低沉有力。' },
    小凌: {
      kind: 'reference',
      id: '隐藏编号',
      label: '隐藏音色',
      authorized: true,
      audio: new Blob(['隐藏音频']),
      text: '隐藏录音文本',
    },
  }
  const items = [
    {
      shot: first,
      line: { name: '杨宁', text: '先别走！', offscreen: false, note: '（急促）【英文字幕：隐藏译文】' },
    },
    { shot: first, line: { name: '杨宁', text: '听。', offscreen: false } },
    { shot: last, line: { name: '杨 宁', text: '还有人？', offscreen: true } },
  ]
  return { p, items, signal: new AbortController().signal }
}

test('同一角色跨镜接话，只调用一次项目导演，保留人物声线及画外音，隔离邻镜台词和录音', async (t) => {
  const { p, items, signal } = fixture()
  const snapshot = structuredClone(items)
  const directions = ['着急喊住', '声量骤降', '小心试探']
  const { mock } = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/text')
    assert.equal(init.signal, signal)
    const { prompt, ...req } = JSON.parse(String(init.body))
    assert.deepEqual(req, { provider: 'codex', model: 'test-director', effort: 'high', refs: [] })
    assert.doesNotMatch(prompt, /隐藏/)
    const brief = JSON.parse(prompt.split('\n').at(-1))
    assert.equal(brief.name, '杨宁')
    assert.equal(brief.acting, '年长女声，低沉有力。')
    assert.equal(brief.shots.length, 2)
    assert.equal(brief.shots[0].voiceDirection, '先急后轻')
    assert.equal(brief.shots[1].before, '对方转身')
    assert.deepEqual(brief.lines, [
      { id: 1, shot: 1, text: '先别走！', offscreen: false, note: '（急促）' },
      { id: 2, shot: 1, text: '听。', offscreen: false },
      { id: 3, shot: 2, text: '还有人？', offscreen: true },
    ])
    return Response.json({
      value: JSON.stringify({
        instruct: '语气先急后缓',
        lines: directions.map((instruct, i) => ({ id: i + 1, instruct })),
      }),
    })
  })
  const plan = await directContinuous(p, items, signal)
  assert.equal(mock.callCount(), 1)
  assert.match(plan.instruct, /^年长女声，低沉有力。.*同一声线.*自然呼吸.*停顿.*只说台词.*语气先急后缓/)
  assert.deepEqual(
    plan.lines,
    directions.map((v) => '年长女声，低沉有力。' + v),
  )
  assert.deepEqual(items, snapshot)
})

test('离线排练不联网，八句长提示仍保留首尾并遵守合成上限', async (t) => {
  const { p, items, signal } = fixture()
  t.mock.method(globalThis, 'fetch', async () => assert.fail('离线不得联网'))
  p.agents.director = 'demo'
  const long = '老'.repeat(80)
  p.characterVoices = { 杨宁: { kind: 'preset', voice: 'Vivian', acting: long } }
  const parts = Array.from({ length: 8 }, (_, i) => ({
    shot: { ...items[0].shot, voiceDirection: (i < 7 ? '柔' : '急').repeat(210) },
    line: { name: '杨宁', text: '词'.repeat(i < 7 ? 13 : 17) + '。', offscreen: false },
  }))
  assert.equal(parts.map((v) => v.line.text).join('').length, 116)
  const plan = await directContinuous(p, parts, signal)
  assert.equal(plan.lines.length, 8)
  assert.ok(plan.instruct.startsWith(long))
  assert.ok(plan.instruct.length <= 240)
  assert.match(plan.instruct, /柔.*急/)
  assert.ok(plan.lines.every((v) => v.length <= 240 && v.startsWith(long)))
  parts[7].line.text += '！'
  await assert.rejects(directContinuous(p, parts, signal), /116/)
})

test('拒绝混入他人台词、无正文、超量及取消的请求', async (t) => {
  const { p, items, signal } = fixture()
  const { mock } = t.mock.method(globalThis, 'fetch', async () => assert.fail('不应发送'))
  const invalid = { ...items[2], line: { ...items[2].line, name: '小凌' } }
  await assert.rejects(directContinuous(p, [...items, invalid], signal), /同一角色/)
  await assert.rejects(directContinuous(p, [], signal), /1 至 8/)
  await assert.rejects(directContinuous(p, [...items, ...items, ...items], signal), /1 至 8/)
  await assert.rejects(directContinuous(p, items, AbortSignal.abort()), { name: 'AbortError' })
  items[1].line.text = '……'
  await assert.rejects(directContinuous(p, items, signal), /台词/)
  assert.equal(mock.callCount(), 0)
})

test('无效响应和缺失、错位或改写的指令都不降级重试', async (t) => {
  const { p, items, signal } = fixture()
  const instruct = '收着说'
  const lines = items.map((_, i) => ({ id: i + 1, instruct }))
  const wrong = [
    'null',
    '{',
    '{}',
    JSON.stringify({ lines }),
    JSON.stringify({ instruct: ' ', lines }),
    JSON.stringify({ instruct, lines, text: '改词' }),
    ...[
      lines.slice(1),
      lines.toReversed(),
      [lines[0], ...lines.slice(0, 2)],
      [lines[0], null, lines[2]],
      [lines[0], { ...lines[1], text: '改词' }, lines[2]],
    ].map((values) => JSON.stringify({ instruct, lines: values })),
  ]
  let value = ''
  const { mock } = t.mock.method(globalThis, 'fetch', async () => Response.json({ value }))
  for (value of wrong) await assert.rejects(directContinuous(p, items, signal), /导演生成连续表演指令失败/)
  assert.equal(mock.callCount(), wrong.length)
})
