import assert from 'node:assert/strict'
import test from 'node:test'
import { applyShotDraft } from '../src/shotDraft.ts'
import type { Shot } from '../src/types.ts'

const base: Shot = {
  id: 'one',
  description: '林晚走进码头。',
  scene: '码头',
  camera: '远景',
  seconds: 4,
  characters: ['林晚'],
  dialogue: '',
}

test('打开表单后 Agent 生成了视频，修改动作保留新视频、配音和其他字段', () => {
  const current: Shot = {
    ...base,
    seconds: 5,
    video: new Blob(['new video']),
    videoSource: 'comfyui',
    videoPrompt: '旧动作',
    dubbing: { voice: 'Vivian', text: '等我', narration: false, audio: new Blob(['voice']) },
    firstFrame: 'new frame',
    storyFirst: true,
    tierOverride: 'premium',
  }
  const next = applyShotDraft(base, { ...base, description: '林晚停下脚步。' }, current)
  assert.equal(next.description, '林晚停下脚步。')
  assert.equal(next.video, current.video)
  assert.equal(next.dubbing, current.dubbing)
  assert.equal(next.tierOverride, 'premium')
  assert.equal(next.seconds, 5)
  assert.equal(next.firstFrame, 'new frame')
  assert.equal(next.framesOutdated, true)
  assert.equal(next.videoOutdated, true)
  assert.equal(next.videoPrompt, undefined)
  assert.equal(current.videoPrompt, '旧动作')
})

test('同一字段冲突时拒绝覆盖，未改动或改成相同内容时直接保留当前版本', () => {
  const current = { ...base, camera: '中景', video: new Blob(['new video']) }
  assert.throws(() => applyShotDraft(base, { ...base, camera: '近景' }, current), /景别与运镜.*中景/)
  assert.equal(applyShotDraft(base, { ...base, characters: ['林晚'] }, current), current)
  assert.equal(applyShotDraft(base, { ...base, camera: '中景' }, current), current)
  assert.throws(() => applyShotDraft(base, base, { ...current, id: 'other' }), /镜头已变更/)
})

test('只改表演要求不会重置新增的角色或已有首帧，修改预期后提示关键帧过期', () => {
  const current = { ...base, characters: ['林晚', '陈屿'], firstFrame: 'first', keyFrame: 'last' }
  const next = applyShotDraft(base, { ...base, expectation: '抬手' }, current)
  assert.deepEqual(next.characters, current.characters)
  assert.equal(next.firstFrame, 'first')
  assert.equal(next.keyFrame, 'last')
  assert.equal(next.framesOutdated, true)
})
