import assert from 'node:assert/strict'
import test from 'node:test'
import { frameDescription, needsAutoFrame } from '../src/autoFrame.ts'
import { auditStoryboard, localReview, stagingNotes } from '../src/directorReview.ts'
import { makeProject, presets } from '../src/project.ts'
import type { Shot } from '../src/types.ts'
import { directVideo } from '../src/videoDirector.ts'

const signal = new AbortController().signal
const parade: Shot = {
  id: 'carry',
  scene: '皇城夹道',
  characters: ['轿夫'],
  description: '八名轿夫抬着大红花轿向前行进。',
  camera: '中轴高机位俯拍',
  dialogue: '',
  seconds: 5,
}
const empty: Shot = { ...parade, id: 'empty', characters: [], description: '空镜，铜铃轻晃。' }
const episode = { title: '入宫', body: '不上传整集', outline: '', shots: [parade, empty] }
const project = makeProject({
  title: '夜行',
  audience: '',
  prompt: '',
  references: [],
  style: presets[0],
  ratio: '9:16',
  agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
  episodes: [episode],
})

test('抬轿的分镜画面、视频提示词和逐镜文字预检使用一致的受力、走位和面部要求', async () => {
  const local = await directVideo(project, parade, [], '', signal)
  for (const frame of [local.frame, frameDescription(project, parade)]) {
    assert.match(frame, /肩或手托实杠身.*轿底离地/)
    assert.match(frame, /画幅下缘.*半截人物/)
    assert.match(frame, /眼睛自然睁开/)
  }
  assert.match(local.motion, /承重.*支点不滑移/)
  assert.match(local.motion, /眼距.*遮挡前后身份一致.*自然眨眼/)
  const notes = localReview(episode, 0).findings
  assert.match(notes.continuity, /人物走位.*前景.*接触点与受力方向/)
  assert.match(notes.expression, /五官是否漂移.*自然眨眼.*异常眯眼/)
  assert.equal(needsAutoFrame(project, { ...parade, firstFrame: 'manual' }, ''), false)
})

test('仅约束画面实际可见的动作，保留交接、特写、闭眼和刻意前景', () => {
  const cue = (videoPrompt: string) => stagingNotes({ ...parade, videoPrompt })
  const hand = cue('手部特写，紧握纸伞。')
  assert.match(hand.motion, /贴合握处/)
  assert.doesNotMatch(hand.frame + hand.motion + hand.expression, /轿|负重|鼻形|眨眼|前景/)
  const transfer = cue('从画面右侧接过车票，再放下。')
  assert.match(transfer.motion, /松手时刻/)
  assert.doesNotMatch(transfer.motion, /保持相对位置/)
  assert.match(cue('伸手推开门').motion, /触及物件后/)
  for (const text of ['眯起双眼', '闭上双眼', '正在熟睡', '背影远去']) {
    const notes = cue(text)
    assert.doesNotMatch(notes.frame + notes.motion, /自然睁开|自然眨眼/)
  }
  assert.doesNotMatch(cue('过肩，前景人物虚化。').frame, /半截人物/)
  assert.doesNotMatch(cue('手持镜头跟拍，抬头望向轿子。').motion, /握持|承重/)
  const noPeople = stagingNotes({ ...empty, dialogue: '内侍（画外）：抬轿！' })
  assert.ok(Object.values(noPeople).every((s) => !s))
})

test('真实导演只收到各镜适用的文字建议，手动首帧与成片不进入提示词', async (t) => {
  const p = { ...project, agents: { ...project.agents, director: 'codex' as const } }
  const shot = { ...parade, firstFrame: '私有图', video: new Blob(['私有视频']) }
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    const { prompt, refs, directorReview } = JSON.parse(String(init.body))
    requests.push(prompt)
    assert.deepEqual(refs, [])
    const row = {
      expression: '待检',
      speech: '无',
      lips: '无',
      sound: '铃声',
      continuity: '待检',
      issues: [],
    }
    const result = directorReview
      ? { reviews: [1, 2].map((number) => ({ ...row, number })) }
      : { frame: 'Bearers hold the shafts.', motion: 'They march.' }
    return Response.json({ value: JSON.stringify(result) })
  })
  await directVideo(p, shot, [], '', signal)
  const result = await auditStoryboard(p, { ...episode, shots: [shot, empty] }, signal)
  assert.equal(result[0].audit.provider, 'codex')
  assert.doesNotMatch(requests.join(''), /私有|不上传整集/)
  const plan = JSON.parse(requests[0].split('\n').at(-1)!)
  assert.match(plan.staging.frame, /托实杠身/)
  assert.match(plan.staging.motion, /自然眨眼/)
  const rows = JSON.parse(requests[1].split('\n').at(-1)!).shots
  assert.match(rows[0].staging.continuity, /前景.*接触点/)
  assert.match(rows[0].staging.expression, /五官/)
  assert.equal(rows[1].staging, undefined)
})
