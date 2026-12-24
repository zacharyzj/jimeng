import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { wanSoundWorkflow } from '../server/wan-sound.ts'
import { checkedSoundInput } from '../server/wan-input.ts'
import { previousMotion, soundIssue, hasVisibleSpeech } from '../src/wanSound.ts'
import { poseFrames, poseAt } from '../src/wanPose.ts'
import { frameSequence } from '../src/wanFrames.ts'
import { s2vSpeechBeats } from '../src/lipTiming.ts'
import { parseResult } from '../src/skills.ts'
import {
  actDialogue,
  deliveryFor,
  pitchEvidence,
  pitchBend,
  voiceNote,
  voiceContour,
} from '../src/performance.ts'
import { dialogueEdges, matchAmbience, vocalLevel } from '../src/cutSound.ts'
import type { Project, Shot } from '../src/types.ts'
const base = { image: 'cat.png', prompt: 'speak', ratio: '9:16', seconds: 3, seed: 5, prefix: 'muxu/test' }
const shot: Shot = {
  scene: '雪坡',
  characters: ['橘猫'],
  camera: '跟拍',
  description: '橘猫仰头',
  dialogue: '橘猫：停！',
  id: 'cat',
  seconds: 3,
}
test('S2V 原图、音频、控制序列、前镜动作、两组独立增量到达采样器，预热帧不计入时长', () => {
  const g = wanSoundWorkflow({
    ...base,
    audio: 'speech.wav',
    pose: 'arms.png',
    motion: 'prior.png',
    speechStrength: 1,
    poseStrength: 0.75,
  })
  assert.deepEqual(g['8'].inputs.audio_encoder_output, ['17', 0])
  assert.deepEqual(g['17'].inputs.audio, ['15', 0])
  assert.deepEqual(g['8'].inputs.ref_image, ['7', 0])
  assert.deepEqual(g['8'].inputs.ref_motion, ['21', 0])
  assert.deepEqual(g['8'].inputs.control_video, ['20', 0])
  assert.deepEqual(g['4'].inputs.model, ['23', 0])
  assert.equal(g['23'].inputs.strength_model, 0.75)
  assert.deepEqual(g['23'].inputs.model, ['22', 0])
  assert.deepEqual(g['22'].inputs.model, ['18', 0])
  assert.deepEqual(g['10'].inputs.samples, ['25', 0])
  assert.equal(g['11'].inputs.batch_index, 3)
  assert.equal(g['11'].inputs.length, 48)
  assert.equal(g['13'].inputs.fps, 16)
  const raw = wanSoundWorkflow(base)
  for (const key of ['15', '20', '21', '22', '23']) assert.equal(raw[key], undefined)
  assert.equal(raw['13'].inputs.audio, undefined)
  assert.deepEqual(raw['4'].inputs.model, ['18', 0])
  assert.throws(() => wanSoundWorkflow({ ...base, poseStrength: 1 }), /权重/)
  assert.throws(() => wanSoundWorkflow({ ...base, audio: '../other.wav' }), /音轨/)
})
test('姿态归一化、插值与时长校验，静止段也保留原始时码', async () => {
  const f = (v: number) => ({
    people: [{ pose_keypoints_2d: Array.from({ length: 25 }, (_, i) => [i * 2, v, 1]).flat() }],
  })
  const fs = poseFrames({ width: 100, height: 100, frames: [f(25), f(75)] })
  assert.deepEqual(poseAt(fs, 0.5)[0][8], [0.18, 0.5])
  assert.throws(() => poseFrames(f(70)), /没有可见/)
  const frame = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const pose = Buffer.from(await frameSequence(Array(49).fill(frame)).arrayBuffer()).toString('base64')
  assert.equal(checkedSoundInput({ pose }, 3).pose, pose)
  assert.throws(() => checkedSoundInput({ pose }, 5), /帧数/)
  assert.throws(() => checkedSoundInput({ motion: pose }, 3), /帧数/)
  assert.throws(() => checkedSoundInput({ speech: pose }, 3), /16 kHz/)
  assert.throws(() => checkedSoundInput({ speechStrength: 1 }, 3), /权重/)
  assert.throws(() => checkedSoundInput({ pose, poseStrength: 2 }, 3), /权重/)
})
test('接续只采信有效的同场同角色前镜，明确跳切、旁白、缺增量与过期姿态分别处理', () => {
  const prev = { ...shot, video: new Blob(['mp4']) }
  assert.equal(previousMotion(shot, prev), prev.video)
  assert.equal(previousMotion({ ...shot, camera: '跳切' }, prev), undefined)
  assert.equal(previousMotion({ ...shot, scene: '市内' }, prev), undefined)
  assert.equal(previousMotion({ ...shot, characters: ['兔子'] }, prev), undefined)
  assert.equal(previousMotion(shot, { ...prev, videoOutdated: true }), undefined)
  assert.equal(previousMotion({ ...shot, s2v: { continuity: 'off' } }, prev), undefined)
  assert.equal(
    hasVisibleSpeech({ ...shot, dubbing: { text: '', voice: 'a', audio: new Blob(), narration: true } }),
    false,
  )
  assert.match(
    soundIssue({ ...shot, s2v: { pose: new Blob(), poseRatio: '9:16', poseSeconds: 5 } }, '9:16'),
    /时长/,
  )
  assert.match(
    soundIssue(
      { ...shot, s2v: { pose: new Blob(), poseRatio: '9:16', poseSeconds: 3, poseStrength: 1 } },
      '9:16',
      false,
    ),
    /增量/,
  )
})
test('导演分镜保留预期、语气和音调，用现有语音验证时码与手动覆盖', async () => {
  const p = { episodes: [{}], shotLength: 5 } as Project
  const spec = {
    ...shot,
    expectation: '镜尾抓稳包裹',
    voiceDirection: '先惊后急，重读停',
    intonation: '先扬后落',
  }
  const read = (s: object) => parseResult(p, 'shots', 0, JSON.stringify({ shots: [s] })).episodes![0].shots[0]
  const s = read(spec)
  assert.equal(s.voiceDirection, spec.voiceDirection)
  assert.equal(s.expectation, spec.expectation)
  assert.equal(s.intonation, spec.intonation)
  assert.equal(read({ ...spec, intonation: 'bogus' }).intonation, undefined)
  const turns = '橘猫：惊慌，先扬后落\n二哈：疑惑，尾音上扬'
  assert.equal(voiceContour(voiceNote(turns, '二哈')), '上扬')
  assert.equal(voiceContour(voiceNote(turns, '橘猫')), '先扬后落')
  assert.equal(deliveryFor(s, '停！', false), 'startled')
  assert.ok(pitchBend(s.intonation, 0.4) > 0 && pitchBend(s.intonation, 1) < 0)
  assert.equal(pitchEvidence(new Float32Array(48000), 24000), undefined)
  const audio = new Blob([new Uint8Array(readFileSync('public/voices/kokoro-52.wav'))], { type: 'audio/wav' })
  const dub = { audio, narration: false, voice: 'sample', text: 'stop' }
  const result = await actDialogue(s, dub, 'auto')
  assert.equal(result.audio.size, audio.size)
  assert.equal(result.dry, audio)
  const data = Buffer.from(await result.audio.arrayBuffer())
  const pcm = Float32Array.from(
    new Int16Array(data.buffer, data.byteOffset + data.indexOf('data') + 8),
    (n) => n / 32768,
  )
  assert.equal(pitchEvidence(pcm, data.readUInt32LE(24))?.length, 3)
  assert.equal((await actDialogue(s, result, 'neutral')).audio, audio)
})
test('短叫与持续惊叫使用实际发声窗口，旁白或无声时不发口型提示', () => {
  const s = {
    ...shot,
    dialogue: '橘猫：喵！',
    dubbing: { audio: new Blob(), narration: false, voice: 'cat', text: '喵！' },
  }
  assert.match(s2vSpeechBeats(s, [{ start: 0.37, end: 1.58 }]), /sustained cry.*0.37–1.58/)
  assert.match(s2vSpeechBeats(s, [{ start: 0.1, end: 0.4 }]), /single call/)
  assert.equal(s2vSpeechBeats(s, []), '')
  assert.equal(
    s2vSpeechBeats({ ...s, dubbing: { ...s.dubbing, narration: true } }, [{ start: 0.1, end: 1.5 }]),
    '',
  )
})
test('切点平滑只触及声音边缘，保留正文采样与声轨长度', () => {
  const x = new Float32Array(24000).fill(0.2)
  const b = { length: x.length, sampleRate: 24000, numberOfChannels: 1, getChannelData: () => x }
  assert.equal(vocalLevel(b).gain, 1)
  assert.equal(vocalLevel(b, 1).gain, 1.32)
  matchAmbience(b, 0.5, [-0.12], 1)
  assert.ok(Math.abs(x[0] * 0.5 + 0.12) < 1e-5)
  dialogueEdges(b, 1)
  assert.equal(Math.abs(x[0]), 0)
  assert.equal(x[x.length - 1], 0)
  assert.equal(x[12000], Math.fround(0.2))
})
