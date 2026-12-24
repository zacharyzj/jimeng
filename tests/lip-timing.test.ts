import { speechWindows } from '../src/directorReview.ts'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import type { Shot, Episode, Project } from '../src/types.ts'
import { wanSpeechBeats, calibrateShot, timingPending, timingRanges } from '../src/lipTiming.ts'
import { playable, changePost, removeLipSync, timingInput, type Dubbing } from '../src/sound.ts'
import { deliveryFor, expression, spokenText, actDialogue } from '../src/performance.ts'
import { parseDialogue } from '../src/voiceTurns.ts'
import { checkedRanges } from '../server/local-render.ts'

const movie = new Blob(['master'])
const audio = new Blob(['speech'])
const shot = {
  id: 'a',
  description: '地上结冰，牵引绳骤然绷断',
  dialogue: '甲：停下！',
  seconds: 3,
  characters: ['甲'],
  video: movie,
  videoSource: 'comfyui',
} as Shot
const dub = { narration: false, audio, text: '停下！', voice: 'Vivian' }
const spoken = { ...shot, dubbing: dub }
const point = { x: 0.52, y: 0.48, width: 0.15 }
const position = (frame: number, turn = 1) => ({ ...point, frame, turn, stylized: true })
test('视频和配音到达次序、旁白、画外音、离线预演及取消', async () => {
  assert.equal(timingPending(shot)?.state, 'waiting')
  assert.equal(timingPending({ ...shot, dialogue: '甲（心声）：别慌' })?.state, 'skipped')
  assert.equal(timingPending({ ...spoken, dialogue: '甲（心声）：别慌' })?.state, 'skipped')
  assert.equal(timingPending({ ...spoken, video: undefined }), undefined)
  assert.equal(timingPending(spoken), undefined)
  const run = (s: Shot, signal = new AbortController().signal) =>
    calibrateShot({} as Project, {} as Episode, 0, s, signal)
  assert.equal((await run({ ...spoken, dubbing: { ...dub, narration: true } }))?.state, 'skipped')
  assert.equal((await run({ ...spoken, dubbing: { ...dub, text: '嗷呜！' } }))?.state, 'skipped')
  assert.equal(await run({ ...spoken, videoSource: 'demo' }), undefined)
  await assert.rejects(run(spoken, AbortSignal.abort()), { name: 'AbortError' })
})
test('只接受正确说话段、可见格和有效坐标，多人不会默认给听众做口型', () => {
  const turns = [
    { name: '甲', start: 0, end: 1 },
    { name: '乙', start: 1, end: 2, offscreen: true },
    { name: '乙', start: 2, end: 3 },
  ]
  const group = {
    ...spoken,
    characters: ['甲', '乙'],
    dubbing: { ...dub, dialogue: { source: '', turns } } as Dubbing,
  }
  assert.deepEqual(timingRanges(group, 3, 12, []), [])
  assert.deepEqual(timingRanges(spoken, 3, 12, []), [])
  assert.equal(timingRanges(spoken, 3, 0, undefined).length, 1)
  const ranges = timingRanges(group, 3, 12, [
    position(1),
    position(2),
    position(6, 2),
    position(9, 1),
    position(10, 3),
    position(10, 3),
    position(11, 3),
    { ...position(12, 3), width: 2 },
  ])
  assert.equal(ranges.length, 1)
  assert.equal(ranges[0].anchors.length, 2)
  assert.equal(ranges[0].end, 1)
  assert.equal(ranges[0].stylized, true)
  assert.deepEqual(checkedRanges(ranges), ranges)
  const prior = {
    ...group,
    lipSync: { model: 'latentsync' as const, segments: [{ ...turns[2], mouth: point }] },
  }
  assert.equal(timingRanges(prior, 3, 0, [])[0].start, 2)
  assert.deepEqual(timingRanges(prior, 3, 0, [])[0].mouth, point)
  assert.throws(() => checkedRanges([...ranges, ...ranges]))
  assert.throws(() => checkedRanges([{ start: 0, end: 1, mouth: { ...point, x: 1.5 } }]))
  assert.throws(() => checkedRanges([{ start: 0, end: 1, anchors: [{ ...point, time: 1.5 }] }]))
})
test('实测人声窗口仅用于提示，审查范围延伸到发声前后，不能跨入画外音或下一位说话人', () => {
  const line = { name: '甲', text: '停下！', start: 0.45, end: 1.32, offscreen: false }
  const single = { ...spoken, dubbing: { ...dub, timeline: [line] } }
  const singleRanges = timingRanges(single, 3, 12, [position(1), position(4), position(9), position(12)])
  assert.equal(singleRanges[0].start, 0)
  assert.equal(singleRanges[0].end, 3)
  assert.equal(singleRanges[0].anchors.length, 4)
  assert.match(wanSpeechBeats(single, [{ start: 0, end: 3 }]), /0\.45-1\.32/)
  const turns = [
    { ...line, start: 0, end: 1.5 },
    { ...line, start: 1.5, end: 2, offscreen: true },
    { ...line, name: '乙', start: 2, end: 3 },
  ].map((t) => ({ ...t, voice: 'Vivian', voiceVersion: 'test' }))
  const multi = {
    ...spoken,
    characters: ['甲', '乙'],
    dubbing: {
      ...dub,
      dialogue: { source: '', turns },
      timeline: [line, turns[1], { ...turns[2], start: 2.3, end: 2.7 }],
    },
  }
  const groupRanges = timingRanges(multi, 3, 12, [
    position(1),
    position(5),
    position(7, 2),
    position(8, 2),
    position(10, 3),
    position(12, 3),
  ])
  assert.deepEqual(
    groupRanges.map(({ start, end }) => [start, end]),
    [
      [0, 1.5],
      [2, 3],
    ],
  )
  assert.deepEqual(checkedRanges(groupRanges), groupRanges)
  const synced = {
    ...multi,
    lipSync: { model: 'latentsync' as const, segments: [{ ...turns[2], mouth: point }] },
  }
  const ranges = timingRanges(synced, 3, 12, [])
  assert.equal(ranges.length, 1)
  assert.equal(ranges[0].start, 2)
  assert.deepEqual(ranges[0].mouth, point)
})
test('H3 画内声音引导下的独立动物叫声可复核，画外音不参与', () => {
  const guided = {
    ...spoken,
    renderRun: { h3Audio: true } as Shot['renderRun'],
    dubbing: { ...dub, text: '嗷呜！' },
  }
  assert.equal(timingPending(guided), undefined)
  assert.equal(
    timingPending({ ...guided, dubbing: { ...guided.dubbing, narration: true } })?.state,
    'skipped',
  )
})
test('预览和导出选用复测通过的版本，重做处理不叠加校准，恢复时保留底片', () => {
  const corrected = new Blob(['corrected'])
  const base = new Blob(['clean'])
  const updated = {
    ...spoken,
    processed: {
      video: base,
      width: 512,
      height: 512,
      fps: 24,
      seconds: 3,
      upscale: true,
      interpolate: true,
      deflicker: false,
    },
    timing: { state: 'corrected' as const, detail: '', video: corrected },
  }
  assert.equal(playable(updated), corrected)
  assert.equal(timingInput(updated), base)
  assert.equal(playable({ ...updated, dubbing: undefined }), base)
  assert.equal(playable({ ...updated, timing: { ...updated.timing, state: 'rejected' } }), base)
  assert.equal(playable({ ...updated, ...removeLipSync(updated) }), base)
  assert.equal(playable({ ...updated, ...changePost(updated) }), movie)
})
test('表演提示与对白分开，中英文、画外和手动语气优先级', async () => {
  const [a, b] = parseDialogue('甲（惊慌）：停下！\n乙：（低声）小心。', ['甲', '乙'], true)
  assert.equal(a.text, '停下！')
  assert.equal(deliveryFor(shot, a.text, false, 'auto', a.note), 'startled')
  assert.equal(deliveryFor(shot, b.text, false, 'auto', b.note), 'tender')
  assert.equal(deliveryFor(shot, 'Whoa—the rope snapped! Stop!', false), 'startled')
  assert.equal(deliveryFor(shot, '救命', true), 'neutral')
  assert.equal(deliveryFor(shot, '救命', false, 'neutral'), 'neutral')
  assert.equal(spokenText('（惊慌）绳子断了！').text, '绳子断了！')
  assert.notDeepEqual(expression('startled', 0.3, 0), expression('startled', 0.99, 0))
  assert.notDeepEqual(expression('startled', 0.3, 0), expression('startled', 0.3, 1))
  const dry = new Blob(['original'])
  assert.equal((await actDialogue(shot, { ...dub, dry }, 'neutral')).audio, dry)
  await assert.rejects(actDialogue(shot, dub, 'urgent'), /PCM/)
})

test('现有录音的语气可更换、重复应用和恢复，保留音轨时长与旁白采样', async () => {
  const wav = await readFile(new URL('../public/voices/Aiden.wav', import.meta.url))
  const original = new Blob([wav], { type: 'audio/wav' })
  const acted = await actDialogue(shot, { ...dub, audio: original }, 'auto', '（惊慌）')
  assert.equal(acted.audio.size, wav.length)
  assert.equal(acted.dry, original)
  assert.equal(acted.deliveryNote, '（惊慌）')
  const first = Buffer.from(await acted.audio.arrayBuffer())
  assert.notDeepEqual(first, wav)
  assert.deepEqual(first.subarray(0, 44), wav.subarray(0, 44))
  const again = await actDialogue(shot, acted, 'auto')
  assert.deepEqual(Buffer.from(await again.audio.arrayBuffer()), first)
  assert.equal((await actDialogue(shot, again, 'neutral')).audio, original)
  const turns = [
    { start: 0, end: 1, text: 'Yes', name: '甲', voice: 'Aiden', voiceVersion: 'Aiden', offscreen: true },
    { start: 1, end: 3, text: 'Stop!', name: '乙', voice: 'Aiden', voiceVersion: 'Aiden', offscreen: false },
  ]
  const group = await actDialogue(shot, { ...dub, audio: original, dialogue: { source: '', turns } }, 'auto')
  const cut = wav.indexOf('data') + 8 + wav.readUInt32LE(28)
  const edited = Buffer.from(await group.audio.arrayBuffer())
  assert.deepEqual(edited.subarray(0, cut), wav.subarray(0, cut))
  assert.notDeepEqual(edited.subarray(cut), wav.subarray(cut))
})

test('Wan 从干声测量发声停顿，排除孤立尖峰、旁白及非语言叫声', () => {
  const power = new Float64Array(400)
  power.fill(0.1, 6, 112)
  power.fill(0.2, 129, 203)
  power.fill(0, 65, 69)
  power[335] = 1
  const beats = speechWindows(power, 0.01, 4)
  assert.deepEqual(beats, [
    { start: 0.06, end: 1.12 },
    { start: 1.29, end: 2.03 },
  ])
  const hint = wanSpeechBeats(spoken, beats)
  assert.match(hint, /0.06-1.12, 1.29-2.03/)
  assert.match(hint, /Quick, distinct/)
  assert.match(wanSpeechBeats({ ...spoken, dubbing: { ...dub, delivery: 'tender' } }, beats), /gentle/)
  assert.doesNotMatch(hint, /停下|Vivian/)
  for (const s of [
    shot,
    { ...spoken, dubbing: { ...dub, narration: true } },
    { ...spoken, dialogue: '甲（心声）：别慌' },
    { ...spoken, dubbing: { ...dub, text: '嗷呜！' } },
  ])
    assert.equal(wanSpeechBeats(s, beats), '')
  assert.equal(wanSpeechBeats(spoken, []), '')
})
test('Wan 多人镜头按发声区间截取各自对白，跳过画外音与身份不明的角色', () => {
  const turns = [
    { name: '甲', start: 0, end: 0.7 },
    { name: '乙', start: 0.75, end: 1, offscreen: true },
    { name: '乙', start: 1.1, end: 2 },
  ].map((t) => ({ offscreen: false, voice: 'Vivian', voiceVersion: 'test', text: '等等', ...t }))
  const s = { ...spoken, characters: ['甲', '乙'], dubbing: { ...dub, dialogue: { source: '', turns } } }
  const beats = [{ start: 0.24, end: 1.8 }]
  assert.match(wanSpeechBeats(s, beats), /甲 0.24-0.70, 乙 1.10-1.80/)
  assert.equal(wanSpeechBeats({ ...s, characters: ['甲', '丙'] }, beats), '')
})
