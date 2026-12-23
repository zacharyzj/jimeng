import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject, presets } from '../src/project.ts'
import { steps } from '../src/generate.ts'
import { planVideos, videoStats, type VideoItem } from '../src/videoPlan.ts'
import type { Shot } from '../src/types.ts'

function shot(id: string, source?: Shot['videoSource'] | 'unknown', seconds = 4): Shot {
  return {
    id,
    scene: '渡口',
    characters: [],
    description: '日落',
    dialogue: '',
    camera: '全景',
    seconds,
    video: source ? new Blob([id], { type: 'video/mp4' }) : undefined,
    videoSource: source === 'unknown' ? undefined : source,
  }
}

function project() {
  return makeProject({
    title: '归舟',
    audience: '',
    prompt: '',
    ratio: '9:16',
    style: presets[0],
    references: [],
    agents: { analyst: 'demo', writer: 'demo', director: 'demo' },
    episodes: [
      [shot('one', 'demo', 3), shot('two', 'comfyui'), shot('three', undefined, 5), shot('four', 'unknown')],
      [],
      [shot('five', 'gemini'), shot('six', 'demo'), shot('seven'), shot('eight', 'demo', 7)],
    ].map((shots, i) => ({ title: '渡口' + i, outline: '', body: '渡口', shots })),
  })
}
const ids = (items: VideoItem[]) => items.map(({ shot }) => shot.id)

test('本机任务可按镜头选择，按集补齐或全剧只替换预演，按分镜顺序提交', () => {
  const p = project()
  assert.equal(p.mediaAgents?.video.provider, 'comfyui')
  assert.deepEqual(videoStats(p.episodes[0].shots), { previews: 1, finished: 2, missing: 1 })
  assert.deepEqual(
    ids(
      planVideos(p, { range: 'shots', index: 0, selected: new Set(['four', 'three', 'one', 'two']) }).chosen,
    ),
    ['one', 'three'],
  )
  assert.deepEqual(ids(planVideos(p, { range: 'episode', index: 2, previews: false }).chosen), ['seven'])
  const plan = planVideos(p, { range: 'all', index: 2, missing: false })
  assert.deepEqual(ids(plan.chosen), ['one', 'six'])
  assert.deepEqual(ids(plan.blocked), ['eight'])
  assert.equal(plan.emptyEpisodes, 1)
  assert.deepEqual(
    steps(p, 'video', 0, undefined, true).map((s) => [s.index, s.id]),
    [
      [0, 'one'],
      [0, 'three'],
      [2, 'six'],
      [2, 'seven'],
    ],
  )
})

test('有来源和来源不明的正式片都受到保护，单镜明确重拍除外', () => {
  const p = project()
  for (const id of ['two', 'four']) {
    assert.deepEqual(
      steps(p, 'video', 0, id).map((s) => s.id),
      [id],
    )
    assert.deepEqual(ids(planVideos(p, { range: 'episode', index: 0, retakeId: id }).chosen), [
      'one',
      'three',
    ])
  }
  p.mediaAgents!.video = { provider: 'demo' }
  assert.deepEqual(
    steps(p, 'video', 0, undefined, true).map((s) => s.id),
    ['three', 'seven'],
  )
  assert.deepEqual(steps(p, 'video', 0, 'two'), [])
  assert.deepEqual(
    steps(p, 'video', 0, 'one').map((s) => s.id),
    ['one'],
  )
})

test('Wan 超出时长范围的原片和空镜头单列，不影响其它服务', () => {
  const p = project()
  p.episodes[0].shots = [
    shot('short', undefined, 2),
    shot('float', 'demo', 3.5),
    shot('long', 'demo', 6),
    shot('ok', undefined, 5),
  ]
  const plan = planVideos(p, { range: 'episode', index: 0 })
  assert.deepEqual(ids(plan.blocked), ['short', 'float', 'long'])
  assert.deepEqual(ids(plan.chosen), ['ok'])
  p.mediaAgents!.video = { provider: 'gemini' }
  assert.deepEqual(
    steps(p, 'video', 0).map((s) => s.id),
    ['short', 'float', 'long', 'ok'],
  )
})
