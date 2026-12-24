import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assess,
  acceptTake,
  changeTake,
  parseCues,
  plannedModel,
  reworkReason,
  shotKey,
  snapshot,
  type RenderRun,
} from '../src/localTake.ts'
import { previousMotion, continuityFrames } from '../src/wanSound.ts'
import { h3Model, wan14Model, wanSoundModel, wanModel } from '../src/media.ts'
import type { Project, Shot } from '../src/types.ts'

const p = { ratio: '9:16' } as Project
const base: Shot = {
  id: 'cat',
  seconds: 3,
  camera: '正面',
  scene: '雪坡',
  description: '雪橇继续下坡',
  characters: ['橘猫'],
  dialogue: '',
  videoSource: 'comfyui',
}
const take = (id: string, state: Shot['takeState'] = 'approved'): Shot => ({
  ...base,
  video: new Blob([id]),
  takeState: state,
  renderRun: { id, seed: 12, created: 1, attempt: 0, model: wanSoundModel.id } as RenderRun,
})
const quality: NonNullable<Shot['quality']> = {
  width: 480,
  height: 854,
  samples: 12,
  duration: 3,
  warnings: [],
  review: { summary: '可见', verdict: 'pass', issues: [], suggestion: '', provider: 'codex' },
}

test('本机版本只在审查确切通过后放行，不能用缺少证据替代通过', () => {
  const s = { ...take('initial'), quality }
  assert.equal(assess(s, true), 'approved')
  assert.equal(assess(s, false), 'uncertain')
  assert.equal(assess({ ...s, quality: { ...quality, review: undefined } }, true), 'uncertain')
  assert.equal(assess({ ...s, timing: { state: 'uncertain', detail: '未定位到嘴部' } }, true), 'uncertain')
  assert.equal(
    assess({ ...s, quality: { ...quality, review: { ...quality.review!, verdict: 'reject' } } }, true),
    'rejected',
  )
})
test('原片、后期和候选分开保留，返工失败不覆盖旧通过版，后镜只引用干净原片', () => {
  const old = { ...take('good'), processed: { video: new Blob(['高清']) } as NonNullable<Shot['processed']> }
  const bad = take('bad', 'rejected')
  const s = acceptTake(old, bad)
  assert.equal(s.video, old.video)
  assert.equal(s.processed?.video, old.processed.video)
  assert.equal(s.alternative?.video, bad.video)
  assert.equal(previousMotion(base, s), old.video)
  const next = acceptTake(s, take('new'))
  assert.equal(next.lastApproved?.video, old.video)
  assert.equal(next.lastApproved?.alternative, undefined)
  assert.equal(previousMotion(base, { ...bad, lastApproved: snapshot(old) }), old.video)
  assert.equal(previousMotion(base, bad), undefined)
})
test('返工上限随任务记录保存，未判定、模糊方向及文字建议不擅自再调用', () => {
  const s = {
    ...take('a', 'rejected'),
    quality: {
      ...quality,
      review: { ...quality.review!, issueKind: 'action' as const, verdict: 'reject' as const },
    },
  }
  assert.match(reworkReason(s)!, /动作/)
  assert.equal(reworkReason({ ...s, takeState: 'uncertain' }), undefined)
  assert.equal(reworkReason({ ...s, renderRun: { ...s.renderRun!, attempt: 1 } }), undefined)
  assert.equal(reworkReason({ ...s, quality }), undefined)
})
test('只将确实用过上一版的续镜标为待复审，反打、跳切和同机位分别选择 0、5 或 13 帧', () => {
  const old = take('old')
  const follow = { ...take('next'), sourceTake: 'old' }
  assert.equal(changeTake([old, follow], 0, take('new'))[1].takeState, 'uncertain')
  assert.equal(changeTake([old, follow], 0, old)[1], follow)
  assert.equal(changeTake([old, base], 0, take('new'))[1], base)
  assert.equal(previousMotion({ ...base, camera: '反打' }, old), undefined)
  assert.equal(previousMotion({ ...base, description: '跳切至远处' }, old), undefined)
  assert.equal(continuityFrames(base, old), 13)
  assert.equal(continuityFrames({ ...base, description: '突然回头' }, old), 5)
})
test('镜头记录核对实际画幅、对白、表演和素材内容，字幕样式不使视频过期', async () => {
  const s = { ...base, dubbing: { audio: new Blob(['wet']), text: '嘿', narration: false, voice: 'Serena' } }
  const key = await shotKey(p, s)
  assert.equal(await shotKey({ ...p, title: '新标题' }, s), key)
  assert.equal(await shotKey(p, { ...s, dubbing: { ...s.dubbing, audio: new Blob(['wet']) } }), key)
  assert.notEqual(await shotKey(p, { ...s, dubbing: { ...s.dubbing, audio: new Blob(['dry']) } }), key)
  assert.notEqual(await shotKey(p, { ...s, voiceDirection: '惊叫' }), key)
  assert.notEqual(await shotKey(p, { ...s, firstFrame: 'different' }), key)
  assert.notEqual(await shotKey({ ...p, ratio: '16:9' }, s), key)
})
test('计划与观察由可信调用方标注，过滤镜外节点；按发声、动作、静景选本机模型', () => {
  const rows = parseCues(
    [
      { kind: 'impact', start: 3 },
      { kind: 'snap', start: 0.92, source: 'observed' },
      { kind: 'turn', start: 0.2, end: 0.6 },
      { kind: 'click', start: 0.1 },
    ],
    3,
    'plan',
  )
  assert.deepEqual(
    rows.map((x) => [x.start, x.source]),
    [
      [0.2, 'plan'],
      [0.92, 'plan'],
    ],
  )
  assert.equal(plannedModel(base), wanModel.id)
  assert.equal(plannedModel({ ...base, description: '驯鹿奔跑' }), wan14Model.id)
  const s = { ...base, dubbing: { voice: 'Serena', text: '停', audio: new Blob(), narration: false } }
  assert.equal(plannedModel(s), wanSoundModel.id)
  const run = { ...base, description: '驯鹿奔跑' }
  assert.equal(plannedModel(run, true), h3Model.id)
  assert.equal(plannedModel({ ...run, wanEndFrame: '雪地' }, true), wan14Model.id)
  assert.equal(plannedModel({ ...run, dubbing: s.dubbing }, true), wanSoundModel.id)
  assert.equal(plannedModel({ ...s, dubbing: { ...s.dubbing, narration: true } }), wanModel.id)
})
