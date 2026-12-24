import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { Project, Shot } from '../src/types.ts'
import { makeProject, presets } from '../src/project.ts'
import {
  prepareVoiceForVideo,
  shotTimeline,
  stampVoice,
  timedWords,
  voiceIssue,
} from '../src/shotTimeline.ts'
import { poseFrames } from '../src/wanPose.ts'
import { continuityFrames, previousMotion } from '../src/wanSound.ts'
import { planAmbience } from '../src/ambience.ts'
import { subtitleCues, episodeSrt } from '../src/subtitles.ts'
import { speechRequest } from '../src/dubbingVoice.ts'
import { speechDirection } from '../src/performance.ts'
import { wanSpeechCue } from '../src/lipTiming.ts'
const base: Shot = {
  id: 'cat',
  scene: '雪坡',
  characters: ['橘猫'],
  camera: '侧面跟拍',
  description: '橘猫保持滑行',
  dialogue: '橘猫：停！停！',
  seconds: 4,
}
const project = makeProject({
  title: '',
  prompt: '',
  audience: '',
  agents: { director: 'demo', writer: 'demo', analyst: 'demo' },
  style: presets[0],
  ratio: '9:16',
  references: [],
  episodes: [],
})
project.assets = [
  { id: 'actor', kind: 'character', name: '橘猫', description: '', variant: '', episodes: [1] },
]
project.characterVoices = { 橘猫: { kind: 'preset', voice: 'Ryan' } }
const audio = new Blob([readFileSync('public/voices/kokoro-52.wav')], { type: 'audio/wav' })
const dub = stampVoice(base, {
  audio,
  voice: 'cast:橘猫',
  voiceVersion: 'Ryan',
  text: '停！停！',
  narration: false,
})
const video = new Blob(['prior'])
const shot = { ...base, dubbing: dub, video }
test('提交和导出都不可把改词、换人、换音色或解绑前的配音当成新对白', async () => {
  assert.equal(voiceIssue(project, shot), '')
  for (const change of [
    { dialogue: '橘猫：走！' },
    { characters: ['二哈'] },
    { dialogue: '二哈：停！停！' },
    { dialogue: '橘猫（画外音）：停！停！' },
  ]) {
    await assert.rejects(prepareVoiceForVideo(project, { ...shot, ...change }), /对白或角色/)
  }
  for (const map of [{}, { 橘猫: { kind: 'preset' as const, voice: 'Vivian' } }]) {
    await assert.rejects(prepareVoiceForVideo({ ...project, characterVoices: map } as Project, shot), /音色/)
  }
  assert.equal(voiceIssue(project, { ...shot, dialogue: '橘猫：停！停！【英文字幕：Stop! Stop!】' }), '')
  const turns = [
    {
      name: '橘猫',
      voice: 'cast:橘猫',
      text: '停！停！',
      start: 0.2,
      end: 1.9,
      offscreen: false,
      voiceVersion: 'Vivian',
    },
  ]
  assert.match(
    voiceIssue(project, { ...shot, dubbing: { ...dub, dialogue: { source: base.dialogue, turns } } }),
    /音色/,
  )
})
test('语气返工只从干声派生，保留图和片，上传录音不自动覆盖', async () => {
  const before = {
    ...shot,
    firstFrame: 'frame',
    synced: video,
    dubbing: { ...dub, dry: audio, audio: new Blob(['stale']) },
  }
  const next = await prepareVoiceForVideo(project, {
    ...before,
    voiceDirection: '惊慌，突然呼喊',
    intonation: '先扬后落',
  })
  assert.equal(next.dubbing!.dry, audio)
  assert.notEqual(next.dubbing!.audio, audio)
  assert.equal(next.dubbing!.audio.size, audio.size)
  assert.equal(next.firstFrame, before.firstFrame)
  assert.equal(next.video, before.video)
  assert.equal(next.synced, undefined)
  assert.equal((await prepareVoiceForVideo(project, next)).dubbing!.audio, next.dubbing!.audio)
  const annotated = await prepareVoiceForVideo(project, { ...shot, dialogue: '橘猫（惊慌）：停！停！' })
  assert.equal(annotated.dubbing!.dry, audio)
  const upload = { ...shot, dubbing: { ...dub, upload: audio, voice: '上传对白' } }
  await assert.rejects(prepareVoiceForVideo(project, { ...upload, intonation: '下落' }), /保留上传/)
  assert.equal(upload.dubbing.upload, audio)
  await assert.rejects(prepareVoiceForVideo(project, shot, AbortSignal.abort()), /abort/i)
})
test('中英文强制对齐的时码按句偏移，第二次呼喊单独开口，字幕不覆盖画外音和手改时码', async () => {
  const first = { name: '橘猫', offscreen: false, start: 0.25, end: 2.25, text: '停！停！' }
  const words = timedWords(
    [
      { text: '停', start: 0.25, end: 0.5 },
      { text: '停', start: 1.25, end: 1.5 },
    ],
    first,
  )!
  const last = { name: '旁白', offscreen: true, text: 'Run away!', start: 2.5, end: 3.5 }
  const second = timedWords(
    [
      { text: 'Run', start: 0, end: 0.25 },
      { text: 'away', start: 0.5, end: 1 },
    ],
    last,
  )!
  assert.equal(second[1].start, 3)
  assert.equal(timedWords([{ text: 'Run', start: 0.5, end: 1 }], last), undefined)
  assert.equal(
    timedWords(
      [
        { text: 'Run', start: 0.2, end: 0.5 },
        { text: 'away', start: 0.4, end: 1 },
      ],
      last,
    ),
    undefined,
  )
  const s = {
    ...shot,
    dubbing: {
      ...dub,
      timeline: [
        { ...first, words },
        { ...last, words: second },
      ],
    },
  }
  const cue = await wanSpeechCue(s, true)
  assert.match(cue, /0.50-0.75, 1.50-1.75/)
  assert.doesNotMatch(cue, /2.50|3.50/)
  assert.deepEqual(subtitleCues(s).slice(0, 2), [
    { text: '停！', start: 0.5, end: 0.75 },
    { text: '停！', start: 1.5, end: 1.75 },
  ])
  const exported = episodeSrt({ shots: [s], title: '雪', outline: '', body: '' })
  assert.match(exported, /00:00:01,500 --> 00:00:01,750/)
  assert.match(exported, /00:00:03,000 --> 00:00:03,500/)
  assert.deepEqual(
    subtitleCues(s, { enabled: true, shots: { cat: { text: '已编辑', start: 0.12, end: 3 } } }),
    [{ text: '已编辑', start: 0.12, end: 3 }],
  )
})
test('拟音跟随实测断口和两次撞击，观察时码覆盖计划并保留奔跑边界', () => {
  const s: Shot = {
    ...shot,
    description: '绳子变细后绷断，橘猫摔地连续翻滚。',
    cues: [
      { kind: 'snap', start: 0.6, source: 'plan' },
      { kind: 'snap', start: 1.4, source: 'observed' },
      { kind: 'impact', start: 3.2, source: 'observed' },
      { kind: 'impact', start: 2.1, source: 'observed' },
      { kind: 'gallop', start: 0.4, end: 1.38, source: 'plan' },
      { kind: 'snap', start: 5, source: 'observed' },
    ],
  }
  assert.deepEqual(
    shotTimeline(s).actions.map((a) => a.start),
    [0.4, 1.4, 2.1, 3.2],
  )
  const plan = planAmbience({ shots: [s], body: '' }, 0)
  assert.deepEqual(
    plan.events.filter((e) => e.kind === 'snap').map((e) => e.time),
    [1.4],
  )
  assert.deepEqual(
    plan.events.filter((e) => e.kind === 'impact').map((e) => e.time),
    [2.1, 3.2],
  )
  const hoof = plan.events.filter((e) => e.kind === 'hoof')
  assert.ok(hoof.length && hoof.every((e) => e.time >= 0.4 && e.time < 1.38))
})
test('同机位接 13 帧，换台词换动作优先 5 帧，反打与坏片不传播，旧通过版仍可接续', () => {
  const prev: Shot = { ...shot, takeState: 'approved' }
  assert.equal(continuityFrames(shot, prev), 13)
  assert.equal(continuityFrames({ ...shot, dialogue: '橘猫：救命！' }, prev), 5)
  assert.equal(continuityFrames({ ...shot, description: '突然转头' }, prev), 5)
  assert.equal(continuityFrames({ ...shot, description: '突然转头', s2v: { tailFrames: 13 } }, prev), 13)
  assert.equal(previousMotion({ ...shot, camera: '反打近景' }, prev), undefined)
  assert.equal(previousMotion({ ...shot, camera: 'jump cut' }, prev), undefined)
  const bad: Shot = { ...prev, video: new Blob(['bad']), takeState: 'rejected' }
  assert.equal(previousMotion(shot, bad), undefined)
  assert.equal(previousMotion(shot, { ...bad, lastApproved: prev }), prev.video)
  assert.equal(
    previousMotion(shot, { ...prev, quality: { warnings: ['严重闪烁'] } as Shot['quality'] }),
    undefined,
  )
})
test('隐藏 OpenPose 眼耳点不丢鼻子、肩部和腿，原始数据可重绘', () => {
  for (const count of [18, 25]) {
    const input = {
      people: [{ pose_keypoints_2d: Array.from({ length: count }, () => [0.2, 0.3, 1]).flat() }],
    }
    const points = poseFrames(input, true)[0][0]
    assert.ok(points.slice(0, 14).every(Boolean))
    assert.ok(points.slice(14).every((p) => !p))
    assert.ok(poseFrames(input)[0][0].every(Boolean))
  }
})
test('表演指令仅送千问预设音色，不混入台词、字幕或其他角色说明', async () => {
  const line = { name: '橘猫', text: '停！', offscreen: false, note: '（惊慌）【英文字幕：Stop!】' }
  const hint = speechDirection(
    { ...shot, voiceDirection: '二哈：轻声；橘猫：惊慌', intonation: '先扬后落' },
    line,
    'auto',
  )
  assert.match(hint, /惊慌.*先扬后落/)
  assert.doesNotMatch(hint, /Stop|轻声/)
  const encode = async () => 'ref'
  assert.deepEqual(await speechRequest('Ryan', undefined, line.text, encode, hint), {
    kind: 'speech',
    text: line.text,
    voice: 'Ryan',
    instruct: hint,
  })
  assert.ok(!('instruct' in (await speechRequest('kokoro:52', undefined, line.text, encode, hint))))
  assert.ok(
    !(
      'instruct' in
      (await speechRequest(
        'cast:橘猫',
        { kind: 'reference', id: 'one', text: 'ref', authorized: true, audio },
        line.text,
        encode,
        hint,
      ))
    ),
  )
})
