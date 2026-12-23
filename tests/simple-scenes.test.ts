import assert from 'node:assert/strict'
import test from 'node:test'
import { chatPrompt } from '../src/chat.ts'
import { demoResult } from '../src/demo.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import { simpleScenesEnabled } from '../src/simpleScenes.ts'
import { buildPrompt } from '../src/skills.ts'
import { directVideo, directionKey } from '../src/videoDirector.ts'
import type { ChatTarget, Project, Shot } from '../src/types.ts'

const signal = new AbortController().signal
const script: ChatTarget = { kind: 'script', scope: 1, focus: 1, outline: false }
const board: ChatTarget = { kind: 'shots', episode: 1 }
const video: ChatTarget = { kind: 'video', episode: 1 }

function project() {
  const p = makeProject({
    title: '',
    prompt: '潮汐来信',
    audience: '',
    ratio: '9:16',
    style: presets[0],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    references: [],
    episodes: [emptyEpisode()],
  })
  p.simpleScenes = true
  return p
}

function briefs(p: Project) {
  return [
    buildPrompt(p, 'outline', 0, ''),
    buildPrompt(p, 'body', 0, '按原稿重写开头'),
    buildPrompt(p, 'shots', 0, ''),
    chatPrompt(p, script, '给我建议'),
    chatPrompt(p, board, '看看分镜'),
    chatPrompt(p, video, '调整镜头'),
  ]
}

test('仅明确启用且视频服务为本机 Wan 时使用简化场景，切回其他服务不改变默认提示词', () => {
  const p = project()
  assert.ok(simpleScenesEnabled(p))
  assert.ok(simpleScenesEnabled({ simpleScenes: true, mediaAgents: p.mediaAgents }))
  assert.equal(simpleScenesEnabled({ simpleScenes: true, media: 'gemini' }), false)
  const defaults = briefs({ ...p, simpleScenes: undefined })
  assert.deepEqual(briefs({ ...p, simpleScenes: false }), defaults)
  for (const provider of ['demo', 'gemini'] as const) {
    p.mediaAgents!.video = { provider }
    assert.equal(simpleScenesEnabled(p), false)
    assert.deepEqual(briefs(p), briefs({ ...p, simpleScenes: false }))
    assert.deepEqual(demoResult(p, 'body', 0, ''), demoResult({ ...p, simpleScenes: false }, 'body', 0, ''))
  }
})

test('写作、重写、拆镜和审阅遵守各自编辑边界，分析与美术不受影响', () => {
  const p = project()
  const original = '原稿：城门口。'
  p.episodes[0].body = original
  const prompts = briefs(p)
  for (const prompt of prompts) assert.match(prompt, /简化场景/)
  for (const prompt of prompts.slice(0, 5)) {
    for (const cue of ['一至两人', '固定机位', '局部特写', '反应镜头', '画外声', '时间线'])
      assert.ok(prompt.includes(cue), cue)
  }
  assert.ok(prompts[1].includes(original))
  assert.match(prompts[1], /按原稿重写开头/)
  assert.match(prompts[2], /仅列本镜可见角色/)
  assert.match(prompts[3], /用户明确要求改稿/)
  assert.match(prompts[4], /不借 edits 增删/)
  assert.match(prompts[5], /不得拆镜/)
  const off = { ...p, simpleScenes: false }
  assert.equal(buildPrompt(p, 'analyze', 0, ''), buildPrompt(off, 'analyze', 0, ''))
  const art = { kind: 'assets' } as const
  assert.equal(chatPrompt(p, art, '查看'), chatPrompt(off, art, '查看'))
  assert.equal(p.episodes[0].body, original)
})

test('离线示例以声音和局部动作保留关键事件及对白，已有正文只按指定文字替换', () => {
  const p = project()
  const off = { ...p, simpleScenes: false }
  const sample = demoResult(p, 'outline', 0, '').episodes![0]
  assert.notEqual(sample.outline, demoResult(off, 'outline', 0, '').episodes![0].outline)
  assert.match(sample.outline, /地面塌陷的闷响/)
  const body = demoResult(p, 'body', 0, '').episodes![0].body
  assert.match(body, /画外传来地面塌陷的闷响/)
  const lines = (text: string) => text.split('\n').filter((line) => /^(林晚|陈屿)/.test(line))
  assert.deepEqual(lines(body), lines(demoResult(off, 'body', 0, '').episodes![0].body))
  p.episodes[0].body = '场1-1 日 外 旧桥\n△ 阿梨捡起钥匙。\n阿梨：等我。'
  assert.equal(demoResult(p, 'body', 0, '').episodes![0].body, p.episodes[0].body)
  assert.equal(
    demoResult(p, 'body', 0, '把钥匙改成信封').episodes![0].body,
    p.episodes[0].body.replace('钥匙', '信封'),
  )
})

test('离线抬轿拆为真实施力者、轿帘和明确跪迎者，只保留当镜角色与原声', () => {
  const p = project()
  const line = '小禾（画外音）：刚才在这里看见的那个人，难道真的是我失踪了整整三年的姐姐？'
  p.episodes[0].body = [
    '场1-1 晨 外 石桥',
    '出场人物：阿星、小禾、仪仗内侍、女官',
    '△ 八名内侍抬着红幔凤驾迎面行来，两侧女官跪迎。铜铃声传来。',
    line,
    '场1-2 日 内 茶室',
    '阿星：走吧。',
  ].join('\n')
  const saved = structuredClone(p)
  const episode = demoResult(p, 'shots', 0, '').episodes![0]
  const shots = episode.shots
  assert.deepEqual(p, saved)
  assert.equal(episode.body, p.episodes[0].body)
  assert.ok(
    shots.every((s) => s.characters.length <= 2 && s.seconds >= 3 && s.seconds <= 5 && /固定/.test(s.camera)),
  )
  assert.deepEqual(shots[0].characters, ['仪仗内侍'])
  assert.match(shots[0].description, /内侍.*肩头.*凤驾.*抬杆/)
  assert.match(shots[1].description, /轿帘.*画外/)
  assert.deepEqual(shots[1].characters, [])
  assert.deepEqual(shots[2].characters, ['女官'])
  assert.match(shots[2].description, /跪迎.*铜铃声/)
  assert.ok(
    shots
      .slice(0, -1)
      .every((s) => s.scene === '石桥' && !/阿星|小禾|八名/.test(s.description + s.characters.join())),
  )
  assert.equal(shots.at(-1)!.scene, '茶室')
  assert.equal(shots.map((s) => s.dialogue).join(''), line + '阿星：走吧。')
  p.episodes[0].body = '场1-1 晨 外 石桥\n出场人物：阿星、轿夫、阿月\n△ 两名轿夫抬轿。'
  const plain = demoResult(p, 'shots', 0, '').episodes![0].shots
  assert.deepEqual(
    plain.map((s) => s.characters),
    [['轿夫'], []],
  )
})

test('离线分镜合并开场的时间、宫墙和灯光，避免将时间词单独拍成空镜', () => {
  const p = project()
  p.episodes[0].body =
    '场1-1 夜 外 夹道\n出场人物：仪仗内侍、女官、阿秀\n△ 深夜，两面朱墙向远处收束，檐下宫灯对称悬挂。灯笼分列开道，八名内侍抬着凤驾迎面行来。两侧女官跪伏，铜铃闷响。'
  const shots = demoResult(p, 'shots', 0, '').episodes![0].shots
  assert.equal(shots.length, 4)
  assert.match(shots[0].description, /深夜.*朱墙.*宫灯.*灯笼/)
  assert.deepEqual(
    shots.map((s) => s.characters),
    [[], ['仪仗内侍'], [], ['女官']],
  )
  assert.match(shots[3].description, /跪伏.*铜铃/)
})

test('已有分镜与自定义运镜不自动删改，导演缓存只在开关生效时失效', async (t) => {
  const p = project()
  const shot: Shot = {
    id: 's1',
    scene: '礼堂',
    characters: ['小惠', '云平', '阿月'],
    seconds: 5,
    camera: '平视固定',
    description: '三人对视',
    videoPrompt: '三人同框抬头，相机快速上升',
    dialogue: '小惠：好。',
  }
  const before = structuredClone(shot)
  const off = { ...p, simpleScenes: false }
  const key = (q: Project) => directionKey(q, shot, [], '')
  assert.notEqual(key(p), key(off))
  const demo = await directVideo(p, shot, [], '', signal)
  for (const text of [demo.frame, demo.motion])
    assert.match(text, /三人同框抬头，相机快速上升.*小惠、云平、阿月.*无关背景/)
  p.agents.director = 'codex'
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)).prompt)
    return Response.json({ value: '{"frame":"Three subjects.","motion":"Camera rises quickly."}' })
  })
  await directVideo(p, shot, [], '', signal)
  assert.match(calls[0], /保留原有出镜人数.*不得拆镜/)
  assert.doesNotMatch(calls[0], /抬轿|一至两人/)
  assert.ok(calls[0].includes(shot.videoPrompt!))
  p.mediaAgents!.video = { provider: 'gemini' }
  await directVideo(p, shot, [], '', signal)
  assert.doesNotMatch(calls[1], /简化场景/)
  assert.equal(key(p), key(off))
  assert.deepEqual(shot, before)
})
