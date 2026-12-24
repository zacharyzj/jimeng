import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { autoFrameKey, needsAutoFrame, planFrame } from '../src/autoFrame.ts'
import { faceCardLayout, frameInputs } from '../src/faceCard.ts'
import { composeFrame } from '../src/generate.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import { drawStoryFrame } from '../src/storyFrames.ts'
import { directionKey } from '../src/videoDirector.ts'
import type { Asset, Reference, Shot } from '../src/types.ts'

// Normalized mouth detections in a 16:9 card with a bust and three views.
const bust = { x: 0.241, y: 0.451, width: 0.05 }
const front = { x: 0.492, y: 0.133, width: 0.014 }
const profile = { x: 0.674, y: 0.138, width: 0.01 }
const faces = [front, profile, bust]
const layout = '特写 + 三视图'
const image = (id: string) => 'data:image/png;base64,' + btoa(id)
const card = 'data:image/jpeg;base64,' + btoa('reframed')
const signal = new AbortController().signal

test('左侧大脸与正面全身保留真实比例，排除侧背面、衣装架误识和不明确的上传图', () => {
  const { detail, full } = faceCardLayout(1672, 941, faces, layout)!
  assert.ok(detail.x < 140 && detail.y === 0 && detail.x + detail.w > 520 && detail.h > 620)
  assert.ok(full.x > 630 && full.x < 685 && full.x + full.w > 960 && full.x + full.w < 1060)
  assert.equal(full.h, 941)
  const share = detail.w / detail.h / (detail.w / detail.h + full.w / full.h)
  assert.ok(share > 0.55 && share < 0.65)
  assert.equal(faceCardLayout(1672, 941, [front, profile], layout), undefined)
  assert.equal(faceCardLayout(1672, 941, [bust, profile], layout), undefined)
  assert.equal(faceCardLayout(1672, 941, [bust, { ...front, width: 0.045 }], layout), undefined)
  assert.equal(faceCardLayout(1672, 941, [], '特写 + 无头三视图'), undefined)
  assert.ok(faceCardLayout(1672, 941, [bust], '特写 + 无头三视图'))
  assert.equal(faceCardLayout(800, 1200, [bust], '单人物立绘'), undefined)
  assert.deepEqual(faceCardLayout(800, 1200, [front], '单人物立绘')?.full, { x: 0, y: 0, w: 800, h: 1200 })
})

function fixture() {
  const shot: Shot = {
    id: 's',
    scene: '长街',
    camera: '全景',
    description: '四名内侍抬轿前行',
    characters: ['内侍'],
    dialogue: '',
    seconds: 4,
  }
  const actor: Asset = {
    id: 'a',
    kind: 'character',
    name: '内侍',
    description: '群像，藏青长袍',
    image: image('actor'),
    variant: '宫装',
    episodes: [],
  }
  const scene: Asset = {
    id: 'b',
    kind: 'scene',
    name: shot.scene,
    description: '石板路',
    image: image('street'),
    variant: '夜景',
    episodes: [],
  }
  const p = makeProject({
    title: '测试',
    style: presets[0],
    ratio: '9:16',
    prompt: '',
    audience: '',
    references: [],
    agents: { director: 'codex', writer: 'demo', analyst: 'demo' },
    episodes: [{ ...emptyEpisode(), shots: [shot] }],
  })
  p.mediaAgents = { image: { provider: 'comfyui', model: 'flux-2-klein-4b' }, video: { provider: 'comfyui' } }
  p.assets = [actor, scene]
  return { p, shot, actor, scene }
}

function browser(t: TestContext, detect = () => Response.json({ value: { faces } })) {
  const draws: number[][] = []
  const calls: { path: string; data: { refs: Reference[]; prompt: string } }[] = []
  class FakeImage {
    naturalWidth = 1672
    naturalHeight = 941
    async decode() {}
  }
  const document = {
    createElement: () => ({
      getContext: () => ({ drawImage: (_img: unknown, ...args: number[]) => draws.push(args) }),
      toDataURL: (_type: string, q: number) => (q === 0.92 ? 'data:image/jpeg;base64,/9j/' : card),
    }),
  }
  for (const [name, value] of Object.entries({ Image: FakeImage, document })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push({ path, data: JSON.parse(String(init.body)) })
    return path === '/api/face-match' ? detect() : Response.json({ value: image('result') })
  })
  return { calls, draws }
}

test('自动首帧实际提交重排后的角色卡和原场景，群像不复制同一张脸，关键帧续用首帧', async (t) => {
  const { p, shot, actor, scene } = fixture()
  const { calls, draws } = browser(t)
  const key = directionKey(p, shot, p.assets, '')
  const plan = planFrame(p, shot, '', p.assets, {
    key,
    provider: 'codex',
    frame: 'Four bearers',
    motion: 'Walk',
  })
  await composeFrame(p, plan.prompt, plan.picked, signal)
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/face-match', '/api/image'],
  )
  assert.deepEqual(calls[0].data, {
    frame: 'data:image/jpeg;base64,/9j/',
    names: [],
    cast: [],
    description: '',
    references: [],
  })
  const first = calls[1].data
  assert.deepEqual(
    first.refs.map((r) => r.data),
    [card, scene.image],
  )
  assert.equal(draws.length, 3)
  assert.equal(draws[1][6], draws[2][4])
  assert.match(first.prompt, /Reference 1: .*distinct faces/)
  assert.match(first.prompt, /Reference 2: match the location/)
  assert.match(first.prompt, /图1「内侍」左侧为脸部特写/)
  assert.equal(actor.image, image('actor'))
  await drawStoryFrame(p, 0, shot, 'first', signal, false)
  assert.deepEqual(
    calls[2].data.refs.map((r) => r.data),
    [card, scene.image],
  )
  assert.match(calls[2].data.prompt, /图1.*前排成员/)
  const manual = image('manual')
  await drawStoryFrame(p, 0, { ...shot, firstFrame: manual }, 'key', signal, false)
  assert.deepEqual(
    calls[3].data.refs.map((r) => r.data),
    [manual, card],
  )
  assert.match(calls[3].data.prompt, /图1为本镜首帧/)
  assert.match(calls[3].data.prompt, /图2「内侍」左侧为脸部特写/)
  assert.equal(draws.length, 3)
  const old = autoFrameKey(p, shot, '')
  assert.match(old, /^klein-v3-face/)
  actor.image = image('changed')
  assert.notEqual(autoFrameKey(p, shot, ''), old)
  assert.equal(needsAutoFrame(p, { ...shot, firstFrame: manual }, ''), false)
  await drawStoryFrame(p, 0, shot, 'first', signal, false)
  assert.equal(calls[4].path, '/api/face-match')
})

test('禁用参考时不做检测，检测失败保留原图，下载地址和过期图片不参与裁切', async (t) => {
  const { p, shot, actor, scene } = fixture()
  const { calls } = browser(t, () => Response.json({ error: '未安装组件' }))
  p.mediaAgents!.image = { provider: 'custom' }
  await drawStoryFrame(p, 0, shot, 'first', signal, false)
  assert.deepEqual(calls[0].data.refs, [])
  await drawStoryFrame(p, 0, shot, 'first', signal, true)
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/image', '/api/face-match', '/api/image'],
  )
  assert.deepEqual(
    calls[2].data.refs.map((r) => r.data),
    [actor.image, scene.image],
  )
  assert.doesNotMatch(calls[2].data.prompt, /左侧为脸部特写/)
  for (const a of [
    { ...actor, image: 'https://example.invalid/img.png' },
    { ...actor, imageOutdated: true },
  ]) {
    const refs: Reference[] = [{ type: 'image', name: a.name, data: a.image! }]
    assert.deepEqual(await frameInputs(refs, [a], layout, signal), { images: refs, notes: [] })
  }
  assert.equal(calls.length, 3)
})

test('本机检测期间取消后不再调用图片服务', async (t) => {
  const { p, shot } = fixture()
  const stop = new AbortController()
  const { calls } = browser(t, () => {
    stop.abort()
    return Response.json({ value: { faces } })
  })
  await assert.rejects(drawStoryFrame(p, 0, shot, 'first', stop.signal, false), { name: 'AbortError' })
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/face-match'],
  )
})
