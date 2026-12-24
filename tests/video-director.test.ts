import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject, presets } from '../src/project.ts'
import { directVideo, directionKey } from '../src/videoDirector.ts'
import type { Asset, Shot } from '../src/types.ts'

const signal = new AbortController().signal
function fixture() {
  const shot: Shot = {
    id: 's1',
    seconds: 4,
    scene: '山道',
    characters: ['小林', '运粮队'],
    description: '小林领着运粮队负重行进',
    camera: '高机位前推',
    dialogue: '小林：跟紧。',
  }
  const design: Asset = {
    id: 'a1',
    kind: 'character',
    name: '小林',
    variant: '冬装',
    description: '蓝棉衣',
    episodes: [1],
    image: 'data:image/png;base64,AA==',
  }
  const p = makeProject({
    title: '无关剧名',
    prompt: '无关设定',
    audience: '',
    ratio: '9:16',
    style: presets[1],
    agents: { director: 'codex', writer: 'harness', analyst: 'demo' },
    references: [{ name: '无关附件', type: 'text', data: '不发送参考' }],
    episodes: [{ title: '', outline: '', body: '无关剧本', shots: [shot] }],
  })
  p.memory = '无关记忆'
  p.assets = [design, { ...design, id: 'a2', name: '无关角色' }]
  p.agentOptions = {
    director: { model: 'director-model', effort: 'high' },
    writer: { model: 'writer-model' },
  }
  return { p, shot, design }
}

test('奔跑提示强调连续蹬离和背景位移，区分慢运镜与明确要求的慢动作', async () => {
  const { p, shot } = fixture()
  p.agents.director = 'demo'
  shot.description = '驯鹿在雪地上飞奔'
  shot.camera = '低机位缓慢跟拍'
  const fast = await directVideo(p, shot, [], '', signal)
  assert.match(fast.frame, /腾空/)
  assert.match(fast.motion, /全速疾跑/)
  assert.match(fast.motion, /背景快速反向/)
  assert.match((await directVideo(p, shot, [], '不要慢动作', signal)).motion, /全速疾跑/)
  assert.doesNotMatch((await directVideo(p, shot, [], '用慢动作展示', signal)).motion, /全速疾跑/)
  shot.videoPrompt = '停在雪地上，眨眼'
  assert.doesNotMatch((await directVideo(p, shot, [], '', signal)).motion, /全速疾跑/)
})

test('仅把当镜可见资料发给导演，独立使用导演模型、思考强度和取消信号', async (t) => {
  const { p, shot, design } = fixture()
  const { mock } = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/text')
    assert.equal(init.signal, signal)
    const { prompt, ...options } = JSON.parse(String(init.body))
    assert.deepEqual(options, { provider: 'codex', model: 'director-model', effort: 'high', refs: [] })
    for (const value of [
      p.ratio,
      p.style.prompt,
      shot.description,
      shot.camera,
      shot.dialogue,
      shot.scene,
      design.description,
      design.variant,
      '侧逆光',
      '英文',
      '中文人名',
      '群像',
      '重心',
      '接地',
      '慢速小幅前推',
    ])
      assert.ok(prompt.includes(value), value)
    assert.doesNotMatch(prompt, /无关|不发送参考|data:image|writer-model/)
    return Response.json({ value: '{"frame":"  小林 mid-stride. ","motion":"Track the whole group."}' })
  })
  const result = await directVideo(p, shot, [design], '侧逆光', signal)
  assert.equal(mock.callCount(), 1)
  assert.deepEqual(result, {
    provider: 'codex',
    key: directionKey(p, shot, [design], '侧逆光'),
    frame: '小林 mid-stride.',
    motion: 'Track the whole group.',
  })
})

test('自定义视频返工覆盖旧画面和运镜，不带入既有镜头结果', async (t) => {
  const { p, shot } = fixture()
  shot.videoPrompt = '队伍停下，固定中景'
  shot.firstFrame = '不发送旧图'
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    const { prompt } = JSON.parse(String(init.body))
    assert.match(prompt, /队伍停下，固定中景/)
    assert.match(prompt, /落雪/)
    assert.doesNotMatch(prompt, /小林领着|不发送旧图/)
    const input = JSON.parse(prompt.split('\n').at(-1))
    assert.equal(input.camera, undefined)
    assert.equal(input.description, undefined)
    return Response.json({ value: '{"frame":"Wide shot.","motion":"The group slows to a stop."}' })
  })
  await directVideo(p, shot, [], '落雪', signal)
})

test('离线导演不联网，群像保留行进动作，空镜与静止镜头不添加走路', async (t) => {
  const { p, shot, design } = fixture()
  p.agents.director = 'demo'
  const { mock } = t.mock.method(globalThis, 'fetch', async () => assert.fail('离线导演不可联网'))
  const group = await directVideo(p, shot, [design], '逆光', signal)
  assert.deepEqual(group, await directVideo(p, shot, [design], '逆光', signal))
  assert.equal(group.provider, 'demo')
  assert.match(group.frame, /运粮队.*冬装.*蓝棉衣/)
  assert.match(group.motion, /脚掌接地.*慢速小幅前推.*面部/)
  const still = await directVideo(p, { ...shot, videoPrompt: '众人原地等候，镜头固定' }, [], '', signal)
  assert.doesNotMatch(still.motion, /负重行进|高机位|迈步/)
  const empty = await directVideo(
    p,
    { ...shot, characters: [], dialogue: '', description: '雪落山间' },
    [],
    '',
    signal,
  )
  assert.match(empty.frame, /空镜/)
  assert.doesNotMatch(empty.motion, /小林|运粮|迈步|面部/)
  assert.equal(mock.callCount(), 0)
})

test('导演缓存只随有效文字输入和导演设置变化，写回媒体本身不会自失效', () => {
  const { p, shot, design } = fixture()
  const key = () => directionKey(p, shot, [design], '')
  const original = key()
  shot.firstFrame = '新图'
  shot.video = new Blob(['新片'])
  design.image = '新造型图'
  p.memory = '新记忆'
  p.agents.writer = 'gemini'
  assert.equal(key(), original)
  for (const patch of [
    { scene: '路口' },
    { description: '队伍转身' },
    { camera: '低机位' },
    { characters: ['小林'] },
    { dialogue: '' },
    { seconds: 3 },
    { videoPrompt: '返工' },
  ])
    assert.notEqual(directionKey(p, { ...shot, ...patch }, [design], ''), original)
  for (const patch of [
    { ratio: '16:9' },
    { style: presets[0] },
    { agents: { ...p.agents, director: 'demo' as const } },
    { agentOptions: { director: { model: 'director-model', effort: 'low' } } },
    { agentOptions: { director: { model: 'other', effort: 'high' } } },
  ])
    assert.notEqual(directionKey({ ...p, ...patch }, shot, [design], ''), original)
  assert.notEqual(directionKey(p, shot, [design], '改成夜景'), original)
  assert.notEqual(directionKey(p, shot, [{ ...design, variant: '夏装' }], ''), original)
  shot.videoPrompt = '原地等候'
  const custom = key()
  shot.camera = '旧机位'
  assert.equal(key(), custom)
})

test('真实导演拒绝无效 JSON 或服务错误，不降级到演示，不泄漏返回内容', async (t) => {
  const { p, shot } = fixture()
  let response: unknown = { error: '未登录' }
  t.mock.method(globalThis, 'fetch', async () => Response.json(response))
  const run = () => directVideo(p, shot, [], '', signal)
  await assert.rejects(run(), /导演.*未登录/)
  for (const value of [
    '私密内容',
    'null',
    '[]',
    '{"frame":"f"}',
    '{"frame":1,"motion":"m"}',
    '{"frame":"f","motion":"  "}',
    '{"frame":"f","motion":"m","extra":1}',
  ]) {
    response = { value }
    await assert.rejects(run(), /导演.*(JSON|frame)/)
  }
})

test('开始前与请求返回时取消均丢弃结果', async (t) => {
  const { p, shot } = fixture()
  const controller = new AbortController()
  const { mock } = t.mock.method(globalThis, 'fetch', async () => {
    controller.abort()
    return Response.json({ value: '{"frame":"f","motion":"m"}' })
  })
  const run = () => directVideo(p, shot, [], '', controller.signal)
  await assert.rejects(run(), { name: 'AbortError' })
  await assert.rejects(run(), { name: 'AbortError' })
  assert.equal(mock.callCount(), 1)
})
