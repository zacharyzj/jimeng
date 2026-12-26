import assert from 'node:assert/strict'
import test from 'node:test'
import { stageView } from '../src/automationPlan.ts'
import { planFrame } from '../src/autoFrame.ts'
import { auditStoryboard } from '../src/directorReview.ts'
import { frameRecomposition } from '../src/firstFrameReview.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import { scenePlan, sceneVisits, sharedScene } from '../src/sceneContinuity.ts'
import { assetsForShot, buildPrompt, imagePrompt } from '../src/skills.ts'
import { drawStoryFrame } from '../src/storyFrames.ts'
import type { Asset, Shot } from '../src/types.ts'

const image = (s: string) => 'data:image/png;base64,' + btoa(s)
const signal = new AbortController().signal

function fixture() {
  const shot = (id: string, scene: string): Shot => ({
    id,
    scene,
    characters: ['芽衣', '白兔'],
    camera: '中景',
    seconds: 4,
    description: '白兔从侧幕走向主桌',
    dialogue: '',
  })
  const first = { ...shot('a', '餐厅'), expectation: '白兔停在窗边，银盖已撤下。' }
  const back = shot('b', '餐厅 · 窗边')
  const episode = {
    ...emptyEpisode(),
    shots: [first, ...Array.from({ length: 7 }, (_, i) => shot(String(i), '林间小路')), back],
  }
  const p = makeProject({
    title: '练习',
    prompt: '',
    audience: '',
    references: [],
    ratio: '9:16',
    style: presets[0],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [episode],
  })
  const room: Asset = {
    id: 'room',
    kind: 'scene',
    name: '餐厅',
    variant: '',
    episodes: [],
    description: '窗下主桌，壁炉紧靠舞台左侧，出菜窗在右。',
    image: image('room'),
  }
  p.assets = [
    room,
    ...first.characters.map((name, i) => ({
      ...room,
      id: 'c' + i,
      name,
      kind: 'character' as const,
      description: name,
      image: image('face' + i),
    })),
  ]
  p.mediaAgents = { image: { provider: 'custom' }, video: { provider: 'comfyui' } }
  return { p, episode, first, back, room }
}

test('同一地点先定全景。跨八镜审查批次回场仍能定位上次同场镜尾，文字计划没有图片', async (t) => {
  const { p, episode, first, back, room } = fixture()
  assert.match(buildPrompt(p, 'analyze', 0, ''), /统一名称/)
  assert.match(imagePrompt(p, room), /完整场景全景图/)
  assert.match(buildPrompt(p, 'shots', 0, ''), /回场承接/)
  const plan = stageView(p, back, 9).scenePlan
  assert.deepEqual(plan, {
    first: 1,
    previous: 1,
    layout: room.description,
    reference: 'available',
    previousEnd: first.expectation,
  })
  assert.equal(sceneVisits(p, episode)[0].plan?.previous, undefined)
  p.agents.director = 'codex'
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { prompt, refs } = JSON.parse(String(init.body))
    assert.deepEqual(refs, [])
    assert.doesNotMatch(prompt, /data:image/)
    const shots = JSON.parse(prompt.split('\n').at(-1)).shots
    if (++calls === 2) assert.deepEqual(shots[0].scenePlan, plan)
    return Response.json({ value: JSON.stringify({ reviews: [] }) })
  })
  await auditStoryboard(p, episode, signal)
  assert.equal(calls, 2)
})

test('双人首帧、关键帧和受力返工保留全景，禁用参考图时只传文字', async (t) => {
  const { p, back, room } = fixture()
  const plan = planFrame(p, back, '', assetsForShot(p, back))
  assert.deepEqual(
    plan.picked.map((a) => a.id),
    ['c0', 'room'],
  )
  const retry = frameRecomposition(
    plan,
    {
      verdict: 'reject',
      provider: 'codex',
      issues: ['接触点悬空'],
      attempts: 1,
      summary: '检查手部',
      suggestion: 'Restage the hand.',
      faces: 1,
      frameId: 'f',
    },
    back,
  )
  assert.deepEqual(retry.picked, plan.picked)
  const inputs: string[][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/image')
    const { prompt, refs } = JSON.parse(String(init.body))
    assert.ok(prompt.includes(room.description))
    inputs.push(refs.map((r: { data: string }) => r.data))
    return Response.json({ value: image('result') })
  })
  const shot = { ...back, firstFrame: image('first') }
  await drawStoryFrame(p, 0, shot, 'first', signal, true)
  await drawStoryFrame(p, 0, shot, 'key', signal, true)
  await drawStoryFrame(p, 0, shot, 'key', signal, false)
  assert.deepEqual(inputs, [[image('face0'), room.image], [shot.firstFrame, room.image], []])
})

test('切回新一集共享布局但不继承上一集走位，过期或缺失全景不用作图像证据', () => {
  const { p, first, back, room } = fixture()
  p.episodes = [
    { ...emptyEpisode(), shots: [first] },
    { ...emptyEpisode(), shots: [back] },
  ]
  assert.equal(sharedScene(p, first), true)
  assert.equal(scenePlan(p, back)?.previousEnd, undefined)
  p.assets = [{ ...room, imageOutdated: true }, ...p.assets.slice(1)]
  assert.equal(scenePlan(p, back)?.reference, 'outdated')
  assert.ok(!planFrame(p, back, '', assetsForShot(p, back)).picked.some((a) => a.kind === 'scene'))
  p.assets = [{ ...room, image: undefined }, ...p.assets.slice(1)]
  assert.equal(scenePlan(p, back)?.reference, 'missing')
  p.episodes = [p.episodes[0]]
  assert.equal(sharedScene(p, first), false)
})
