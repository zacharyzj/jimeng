import test from 'node:test'
import assert from 'node:assert/strict'
import {
  frameEvidence,
  inspectCandidate,
  checkBeforeVideo,
  correctedPrompt,
  frameId,
  type FrameMetrics,
  type FirstFrameReport,
} from '../src/firstFrameReview.ts'
import type { Project, Shot } from '../src/types.ts'

const shot: Shot = {
  id: '1',
  camera: '道路中轴俯拍',
  description: '八名轿夫抬着大红花轿向前行进。',
  characters: ['轿夫'],
  scene: '夹道',
  seconds: 5,
  dialogue: '',
  directorTier: 'premium',
}
const face = (pixels: number, x = 0.5, y = 0.45) => ({
  x,
  y,
  w: pixels / 720,
  h: (pixels * 1.25) / 1280,
  confidence: 0.92,
  yaw: 8,
  pitch: 7,
  roll: 2,
  light: 124,
  contrast: 30,
})
const sample = (...faces: FrameMetrics['faces']): FrameMetrics => ({
  width: 720,
  height: 1280,
  faces,
  similar: [],
})
const signal = new AbortController().signal
const project = { agents: { director: 'demo' } } as Project

test('抬轿群像：按原生输出核实前排脸宽，排除画幅下缘更大的跪迎者', () => {
  const first = frameEvidence(shot, sample(face(25), face(25)), '720p')
  assert.match(first.issues[0], /25.*32/)
  const measured = sample(
    { ...face(57, 0.216, 0.961), light: 41.8 },
    face(37, 0.68),
    face(34, 0.32),
    face(20, 0.15),
  )
  const fixed = frameEvidence(shot, measured, '720p')
  assert.deepEqual(
    fixed.leads.map((f) => f.pixels),
    [37, 34],
  )
  assert.deepEqual(fixed.issues, [])
  assert.match(frameEvidence(shot, measured, '480p').issues[0], /脸宽/)
  assert.equal(
    frameEvidence({ ...shot, tierOverride: 'standard' }, sample(face(29), face(29)), '720p').issues.length,
    0,
  )
})

test('多人重复、光照与角度独立检查，制服相似、双胞胎、独立侧脸和空镜有不同处理', () => {
  const a = { ...face(50), pitch: 34 }
  const b = { ...face(46), light: 222 }
  const m = sample(a, b)
  m.similar.push({ a: 0, b: 1, score: 0.94 })
  assert.equal(frameEvidence(shot, m, '720p').issues.length, 3)
  assert.equal(frameEvidence({ ...shot, description: '双胞胎侧脸，逆光' }, m, '720p').issues.length, 1)
  m.similar[0].score = 0.84
  assert.equal(frameEvidence(shot, m, '720p').issues.length, 2)
  assert.equal(frameEvidence({ ...shot, description: '一名侍卫侧脸' }, sample(a), '720p').issues.length, 0)
  assert.equal(frameEvidence({ ...shot, description: '空镜，门上灯笼' }, sample(), '720p').issues.length, 0)
  assert.equal(
    frameEvidence({ ...shot, description: '驯鹿在奔跑', characters: ['大橘猫', '驯鹿'] }, sample(), '720p')
      .issues.length,
    0,
  )
  const animalAssets = [
    {
      id: 'fox',
      kind: 'character' as const,
      name: '琥珀',
      variant: '主厨正装',
      description: '拟人化优雅红狐狸，戴高厨师帽、系墨绿围裙。',
      episodes: [1],
    },
    {
      id: 'bear',
      kind: 'character' as const,
      name: '栗子',
      variant: '红领结造型',
      description: '毛茸茸的焦糖色掌心迷你小熊。',
      episodes: [1],
    },
  ]
  assert.equal(
    frameEvidence(
      { ...shot, camera: '中景', description: '琥珀优雅鞠躬，栗子在桌布上起舞。', characters: ['琥珀', '栗子'] },
      sample(),
      '576p',
      animalAssets,
    ).issues.length,
    0,
  )
  assert.equal(
    frameEvidence(
      { ...shot, camera: '桌面斜俯固定近景', description: '白手套指尖捏住银质餐盖顶钮。', characters: ['芽衣'] },
      sample(),
      '576p',
    ).issues.length,
    0,
  )
  assert.equal(
    frameEvidence(
      { ...shot, camera: '中景，平视固定', description: '芽衣从画面下方沿青苔小径步步向纵深缓行。', characters: ['芽衣'] },
      sample(),
      '576p',
    ).issues.length,
    0,
  )
})

test('按每次新证据重构，保留参考关系，只有最后一张通过', async () => {
  const reports: FirstFrameReport[] = []
  const { image, report } = await checkBeforeVideo({
    initial: 'A',
    signal,
    review: async (frame, n) =>
      inspectCandidate(
        project,
        shot,
        '720p',
        '队伍迎面行来',
        frame,
        {
          jpeg: '',
          metrics: n === 0 ? sample() : n === 1 ? sample(face(25), face(25)) : sample(face(37), face(34)),
        },
        false,
        n,
        signal,
      ),
    redraw: async (r) => {
      const prompt = correctedPrompt('Eight people\nReference 1: lead', r, shot)
      assert.match(prompt, /Reference 1: lead/)
      assert.match(prompt, /Eight people/)
      return r.attempts === 0 ? 'B' : 'C'
    },
    onReport: (r) => reports.push(r),
  })
  assert.equal(image, 'C')
  assert.equal(report.frameId, frameId('C'))
  assert.equal(report.attempts, 2)
  assert.deepEqual(
    reports.map((r) => r.verdict),
    ['reject', 'reject', 'pass'],
  )
  assert.match(report.measurements!, /37.*34/)
})

test('拒绝最多重构两次，锁定帧不重画，取消后不再提交', async () => {
  let draws = 0
  const base = {
    signal,
    initial: 'A',
    review: async (image: string, n: number) =>
      inspectCandidate(project, shot, '720p', '', image, { jpeg: '', metrics: sample() }, false, n, signal),
  }
  const redraw = async () => String(++draws)
  await assert.rejects(checkBeforeVideo(base), /已保留指定首帧/)
  await assert.rejects(checkBeforeVideo({ ...base, redraw }), /已重构 2 次/)
  const cancel = new AbortController()
  await assert.rejects(
    checkBeforeVideo({
      ...base,
      signal: cancel.signal,
      redraw,
      onReport() {
        cancel.abort()
      },
    }),
    /abort/i,
  )
  assert.equal(draws, 2)
})

test('未授权视觉时仅发送数值，文本导演不能放过小脸或以错误格式放行', async (t) => {
  const p = { agents: { director: 'codex' } } as Project
  const proof = { jpeg: 'private-image', crops: 'private-crop', metrics: sample(face(22), face(26)) }
  let raw = '{"verdict":"pass","summary":"可用","issues":[],"suggestion":""}'
  t.mock.method(globalThis, 'fetch', async (_path: string, options: RequestInit) => {
    const data = JSON.parse(String(options.body))
    assert.deepEqual(data.refs, [])
    assert.equal(data.frameReview, true)
    assert.ok(!data.prompt.includes('private-'))
    return Response.json({ value: raw })
  })
  const run = () => inspectCandidate(p, shot, '720p', '', proof.jpeg, proof, false, 0, signal)
  const report = await run()
  assert.equal(report.verdict, 'reject')
  raw = '{}'
  await assert.rejects(run(), /不完整/)
  await assert.rejects(inspectCandidate(p, shot, '720p', '', '', { jpeg: '' }, false, 0, signal), /未提交/)
})
