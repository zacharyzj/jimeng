import test from 'node:test'
import assert from 'node:assert/strict'
import type { Shot } from '../src/types.ts'
import { voiceBeats, performanceCue, performedMotion } from '../src/voiceDirection.ts'
import { lipRepair, reworkReason } from '../src/localTake.ts'
import { h3CanContinue } from '../src/h3Continuity.ts'

const speech = {
  name: '甲',
  text: '停！停！',
  offscreen: false,
  start: 0.2,
  end: 2.1,
  phrases: [
    { start: 0.2, end: 0.9 },
    { start: 1.4, end: 2.1 },
  ],
}
const s: Shot = {
  id: '6',
  characters: ['甲'],
  scene: '雪坡',
  description: '向前滑',
  camera: '跟拍',
  dialogue: '甲：停！停！',
  seconds: 3,
  dubbing: {
    text: speech.text,
    audio: new Blob(['track']),
    voice: '甲',
    narration: false,
    timeline: [speech],
  },
}
test('实测语音分段驱动起音、重复、闭嘴与接续，不填充镜头外动作', () => {
  const { prompt, cue } = performedMotion(s, 'Turns.', true)
  assert.match(cue, /Before 0.20s.*0.20s–0.90s, 1.40s–2.10s.*pause.*closed through 3.00s/)
  assert.match(prompt, /^Continue.*Turns/)
  const edge = {
    ...s,
    dubbing: { ...s.dubbing!, timeline: [{ ...speech, start: 0, end: 4, phrases: [{ start: 0, end: 4 }] }] },
  }
  assert.doesNotMatch(performanceCue(edge), /Before|stay closed/)
  assert.equal(voiceBeats(edge)[0].end, 3)
})
test('有逐词时码时按停顿合并，过滤画外音和不明说话人', () => {
  const b = {
    ...speech,
    words: [
      { text: '停', start: 0.2, end: 0.3 },
      { text: '下', start: 0.32, end: 0.55 },
    ],
  }
  const other = { ...speech, offscreen: true, name: '乙' }
  const multi = { ...s, characters: ['甲', '乙'], dubbing: { ...s.dubbing!, timeline: [b, other] } }
  assert.deepEqual(voiceBeats(multi), [{ speaker: '甲', start: 0.2, end: 0.55 }])
  assert.match(performanceCue(multi), /甲 0.20s/)
  assert.equal(performanceCue({ ...s, dubbing: { ...s.dubbing!, narration: true } }), '')
  assert.equal(
    performanceCue({ ...multi, dubbing: { ...multi.dubbing, timeline: [{ ...b, name: '' }] } }),
    '',
  )
})
test('只对可信口型失败返工一次，不覆盖成功的局部校准', () => {
  const shot = {
    ...s,
    takeState: 'rejected',
    renderRun: { attempt: 0 },
    timing: {
      state: 'rejected',
      detail: '',
      mismatch: { kind: 'pause', start: 0.9, end: 1.4, detail: '未闭口' },
    },
  } as Shot
  assert.match(reworkReason(shot)!, /停顿/)
  assert.match(performedMotion(s, 'Turns.', false, lipRepair(shot)?.kind).prompt, /Retake.*silent break/)
  assert.equal(reworkReason({ ...shot, renderRun: { ...shot.renderRun!, attempt: 1 } }), undefined)
  assert.equal(reworkReason({ ...shot, autoTiming: false }), undefined)
  assert.equal(reworkReason({ ...shot, timing: { state: 'uncertain', detail: '' } }), undefined)
  const seen = {
    ...shot,
    timing: undefined,
    quality: {
      samples: 12,
      review: {
        verdict: 'reject',
        issueKind: 'lip',
        lip: { start: 0.2, end: 0.9, kind: 'wrong' },
        issues: ['错人'],
      },
    },
  } as Shot
  assert.match(reworkReason(seen)!, /说话人/)
  assert.equal(reworkReason({ ...seen, timing: { state: 'corrected', detail: '' } }), undefined)
})
test('仅发声段未定且本机口型通过，仍允许在持续静音段提取清晰尾帧，不能使用不可靠画面', () => {
  const prev = {
    ...s,
    video: new Blob(['mp4']),
    videoSource: 'comfyui',
    takeState: 'uncertain',
    timing: { state: 'aligned', detail: '' },
    quality: {
      samples: 12,
      warnings: [],
      width: 480,
      height: 854,
      duration: 3,
      review: {
        provider: 'codex',
        summary: '待复核',
        suggestion: '',
        verdict: 'uncertain',
        issueKind: 'speech',
        issues: ['喊声用力不明显'],
      },
    },
  } as Shot
  const next = { ...s, description: '接上镜，压弯' }
  assert.ok(h3CanContinue(next, prev))
  assert.ok(!h3CanContinue(next, { ...prev, seconds: 2.2 }))
  assert.ok(!h3CanContinue(next, { ...prev, timing: undefined }))
  assert.ok(!h3CanContinue(next, { ...prev, quality: { ...prev.quality!, warnings: ['闪烁'] } }))
})
