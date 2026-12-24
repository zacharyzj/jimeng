import test from 'node:test'
import assert from 'node:assert/strict'
import { physicalCue } from '../src/physicalContinuity.ts'
import { frameEvidence, frameRecomposition, type FirstFrameReport } from '../src/firstFrameReview.ts'
import type { Asset, Shot } from '../src/types.ts'
const shot: Shot = {
  id: '01',
  description: '八名轿夫抬着大红花轿向前行进',
  characters: ['轿夫'],
  camera: '高机位大远景',
  seconds: 5,
  scene: '夹道',
  dialogue: '',
}
const report: FirstFrameReport = {
  provider: 'codex',
  verdict: 'reject',
  issues: ['肩膀未承重，轿底贴地'],
  suggestion: 'Eight bearers carry the heavy sedan advancing in the red corridor.',
  summary: '不通过',
  faces: 2,
  attempts: 1,
  frameId: 'a',
}
const cast: Asset = {
  id: '1',
  kind: 'character',
  name: '轿夫队伍',
  description: '蓝袍',
  episodes: [1],
  variant: '',
  image: 'fake-ref',
}
const scene: Asset = {
  ...cast,
  id: '2',
  kind: 'scene',
  name: '夹道',
  description: '朱墙白灯',
  image: 'fake-plate',
}
const plan = { picked: [cast, scene], prompt: 'Start\nReference 1: cast\nReference 2: scene\nSingle still.' }
test('受力关系最后一次重构才松开场景图，保留原角色和场地文字，不改变原计划', () => {
  const next = frameRecomposition(plan, report, shot)
  assert.deepEqual(next.picked, [cast])
  assert.match(next.prompt, /Eight bearers/)
  assert.match(next.prompt, /ample headroom/)
  assert.doesNotMatch(next.prompt, /closer to camera|another step closer/)
  assert.match(next.prompt, /Reference 1: cast/)
  assert.match(next.prompt, /朱墙白灯/)
  assert.doesNotMatch(next.prompt, /Reference 2|fake-plate|fake-ref/)
  assert.equal(plan.picked.length, 2)
  const mixed = frameRecomposition(
    { picked: [scene, cast], prompt: '图1（夹道）环境\n图2（内侍）造型\nStart' },
    report,
    shot,
  )
  assert.match(mixed.prompt, /图1（内侍）造型/)
  assert.doesNotMatch(mixed.prompt, /图2|图1（夹道）/)
  for (const change of [
    { attempts: 0 },
    { issues: ['脸部太小'] },
    { provider: 'demo' as const },
    { suggestion: '' },
  ]) {
    assert.deepEqual(frameRecomposition(plan, { ...report, ...change }, shot).picked, plan.picked)
  }
  assert.deepEqual(frameRecomposition({ ...plan, picked: [scene] }, report, shot).picked, [scene])
})
test('肩杠关系根据首帧判断，正常表演和主动交接不套固定握点', () => {
  const cue = physicalCue(shot, undefined, '二人眼睛自然睁开，肩部承托同一根横杠')
  assert.match(cue, /crossbar/)
  assert.match(cue, /naturally open/)
  assert.match(cue, /roof/)
  assert.match(physicalCue(shot, undefined, '纵杠贴肩'), /original beam layout/)
  assert.doesNotMatch(physicalCue(shot, undefined, '两根纵杠横梁交错'), /single straight crossbar/)
  assert.match(physicalCue(shot, 'action', '横杠贴合'), /planted step/)
  assert.doesNotMatch(
    physicalCue({ ...shot, description: '轿夫抬轿后放下，前景有人经过' }),
    /same shoulder|path ahead stays clear/,
  )
  for (const desc of ['闭上双眼', '低头', '眯眼', '睡着', '闭着双眼', '只拍手', '背影', 'blink']) {
    assert.doesNotMatch(
      physicalCue({ ...shot, camera: '近景', description: desc }, 'pose'),
      /naturally open|brow/,
    )
  }
  assert.doesNotMatch(
    physicalCue({ ...shot, camera: '近景', description: '头发变白，变身' }, 'identity'),
    /Preserve each identity|same side|stable/,
  )
  assert.doesNotMatch(
    physicalCue({ ...shot, description: '抬头望向远方的轿子' }, 'action'),
    /beam|prop aligned/,
  )
})
test('帘后角色与只拍道具的构图不追加前排露脸要求', () => {
  const next = frameRecomposition(
    {
      ...plan,
      prompt:
        'A closed curtain\nReference 1: use the clear face for this character alone. Preserve eyes and nose.\nReference 2: match the location.',
    },
    { ...report, attempts: 0 },
    { ...shot, camera: '仰拍，起始不露脸，拍摄抬轿队伍衣袖' },
  )
  assert.doesNotMatch(next.prompt, /Stage two clearly|clear face|eyelids|fill reaches the eyes/)
  assert.match(next.prompt, /costume and prop details/)
  assert.match(next.prompt, /Reference 2: match the location/)
})
test('边缘大脸不挤掉前排演员，导演仍收到下沿异常线索', () => {
  const face = {
    x: 0.3,
    y: 0.42,
    w: 0.06,
    h: 0.05,
    confidence: 0.96,
    yaw: 0,
    pitch: 0,
    roll: 0,
    light: 110,
    contrast: 60,
  }
  const ev = frameEvidence(
    shot,
    {
      width: 720,
      height: 1280,
      faces: [{ ...face, x: 0.45, y: 0.94, w: 0.2, h: 0.15 }, face, { ...face, x: 0.7 }],
      similar: [],
    },
    '720p',
  )
  assert.deepEqual(
    ev.leads.map((f) => f.i),
    [1, 2],
  )
  assert.deepEqual(ev.edgeFaces, [0])
})
