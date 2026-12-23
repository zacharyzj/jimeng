import test from 'node:test'
import assert from 'node:assert/strict'
import { assignFaces } from '../server/face-match.ts'
import { directorMatches, resolveSpeakers } from '../src/faceMatch.ts'
import { attributeLines, auditStoryboard, auditSync, localReview } from '../src/directorReview.ts'
import { subtitleCues } from '../src/subtitles.ts'
import { planAmbience } from '../src/ambience.ts'
import { makeProject, presets } from '../src/project.ts'
import type { Shot } from '../src/types.ts'

const faces = [
  { x: 0.24, y: 0.4, width: 0.04 },
  { x: 0.68, y: 0.52, width: 0.045 },
]
const names = ['林夏', '陈屿']
const turns = ['林夏', '陈屿', '林夏', '旁白'].map((name, i) => ({
  name,
  start: i,
  end: i + 0.84,
  voice: 'Serena',
  voiceVersion: 'Serena',
  text: '再见' + i,
  offscreen: i === 3,
}))
const signal = new AbortController().signal
const shot: Shot = {
  id: 'm',
  scene: '雪场',
  characters: names,
  description: '林夏在画面左侧，陈屿在画面右侧。',
  camera: '平视',
  dialogue: '林夏：你也来了？',
  seconds: 4,
}
const episode = { title: '下雪了', body: '不应发给校验的整集正文', outline: '', shots: [shot] }
const project = makeProject({
  title: '雪',
  audience: '',
  style: presets[6],
  ratio: '16:9',
  prompt: '',
  references: [],
  agents: { writer: 'demo', director: 'codex', analyst: 'demo' },
  episodes: [episode],
})
const result = {
  expression: '微笑',
  speech: '口语自然',
  lips: '左侧先开口',
  sound: '风声',
  continuity: '两人同框',
  issues: [],
}

test('未署名台词由导演归属，缺少依据时只配音，不采纳新增人物和原句改写', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      value: JSON.stringify({
        speakers: [
          { line: 1, name: '林夏', text: '试图改写' },
          { line: 2, name: '陌生人' },
          { line: 3, name: '陈屿' },
        ],
      }),
    }),
  )
  const lines = ['你好', '再见', '晚安'].map((text, i) => ({
    name: i === 2 ? '林夏' : '',
    text,
    offscreen: false,
  }))
  assert.deepEqual(await attributeLines(project, shot, lines, signal), [
    { ...lines[0], name: '林夏' },
    { ...lines[1], name: '画外音', offscreen: true },
    lines[2],
  ])
})

test('局部证据按站位和造型选人，不按说话顺序、望向或有冲突的位置选人', () => {
  const match = (d: string) => assignFaces(faces, [...names].reverse(), names, d)
  assert.deepEqual(
    match(shot.description).matches.map(({ name, face }) => [name, face]),
    [
      ['林夏', 0],
      ['陈屿', 1],
    ],
  )
  for (const d of [
    '林夏向左看，陈屿望向右侧。',
    '林夏站在画左，陈屿在左侧。',
    '林夏在画面左侧，林夏在画面右侧。',
    '',
  ])
    assert.equal(match(d).matches.length, 0)
  const scores = [
    { name: '陈屿', distances: [0.7, 0.1] },
    { name: '林夏', distances: [0.1, 0.7] },
  ]
  assert.equal(assignFaces(faces, names, names, '', scores).matches.length, 2)
  assert.equal(assignFaces(faces, names, names, '', scores.slice(0, 1)).matches.length, 0)
})

test('导演只选候选编号，确认后按音频时长排段。重复定位不动嘴，旁白只混音', () => {
  const local = assignFaces(faces, names, names, shot.description)
  const pick = (face: number, vision = true) =>
    resolveSpeakers(
      directorMatches(
        JSON.stringify({
          matches: [
            { name: '林夏', face: 2, reason: '白衣', mouth: { x: 0.1 } },
            { name: '陈屿', face, reason: '蓝衣' },
          ],
        }),
        local,
        names,
        vision,
      ),
      turns,
    )
  assert.deepEqual(
    pick(1).segments.map((s) => s.mouth),
    [faces[1], faces[0], faces[1]],
  )
  assert.deepEqual(pick(2).skipped, names)
  assert.deepEqual(pick(1, false).segments, [])
  assert.throws(() => pick(3))
  const duplicate = resolveSpeakers({ ...local, faces: [faces[0], { ...faces[0], x: 0.241 }] }, turns)
  assert.deepEqual(duplicate.segments, [])
  const s = {
    ...shot,
    dubbing: {
      audio: new Blob(),
      narration: false,
      text: '对白',
      voice: 'dialogue',
      dialogue: { source: '', turns },
    },
  }
  assert.deepEqual(
    subtitleCues(s),
    turns.map(({ start, end, text }) => ({ start, end, text })),
  )
  assert.deepEqual(subtitleCues(s, { enabled: true, shots: { m: { text: '覆盖' } } }), [
    { start: 0, end: 4, text: '覆盖' },
  ])
})

test('自动逐镜审查按八镜分组，按编号写回。格式错误的镜头保留本地提醒，项目和隐私数据不改动', async (t) => {
  const shots = Array.from({ length: 9 }, (_, i) => ({ ...shot, id: String(i), firstFrame: '私有首帧' }))
  const updates: number[] = []
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls++
    const { directorReview, refs, prompt, model, effort } = JSON.parse(String(init.body))
    assert.equal(directorReview, true)
    assert.equal(model, 'selected')
    assert.equal(effort, 'low')
    assert.deepEqual(refs, [])
    assert.doesNotMatch(prompt, /私有首帧|整集正文/)
    const rows = JSON.parse(prompt.split('\n').at(-1)).shots
    return Response.json({
      value: JSON.stringify({
        reviews: rows
          .reverse()
          .map(({ number }: { number: number }) =>
            number === 3 ? { number } : { ...result, number, sound: '海风' + number },
          ),
      }),
    })
  })
  const out = await auditStoryboard(
    { ...project, agentOptions: { director: { model: 'selected', effort: 'low' } } },
    { ...episode, shots },
    signal,
    (_, i) => updates.push(i),
  )
  assert.deepEqual(updates, [0, 8, 9])
  assert.equal(calls, 2)
  assert.equal(out[0].audit.findings.sound, '海风1')
  assert.equal(out[8].audit.findings.sound, '海风9')
  assert.equal(out[2].audit.provider, 'demo')
  assert.match(out[2].audit.limitation!, /未完成/)
  assert.equal(shots[0].audit, undefined)
})

test('本机雪板音不被道具或对白误触发，后期检查不发送声音和项目私有资料', async (t) => {
  assert.ok(!planAmbience({ ...episode, shots: [{ ...shot, dialogue: '我想滑雪' }] }, 0).beds.includes('ski'))
  const ski = { ...episode, shots: [{ ...shot, description: '大橘猫沿雪坡滑雪，风声呼啸。' }] }
  assert.ok(localReview(ski, 0).findings.sound.includes('雪板擦雪'))
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body))
    assert.equal(data.directorReview, true)
    assert.deepEqual(data.refs, [])
    assert.doesNotMatch(data.prompt, /不应发给|私有音色|data:audio|voiceVersion/)
    return Response.json({ value: JSON.stringify({ ...result, number: 1 }) })
  })
  const s = {
    ...shot,
    dubbing: {
      audio: new Blob(['私有音色']),
      narration: false,
      text: '对白',
      voice: 'dialogue',
      dialogue: { source: '', turns },
    },
  }
  const check = await auditSync(project, { ...episode, shots: [s] }, 0, undefined, signal)
  assert.equal(check.provider, 'codex')
  assert.ok(check.issues.includes('无法读取配音电平。'))
})
