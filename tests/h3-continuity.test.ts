import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { h3CanContinue, h3ContinueFrame } from '../src/h3Continuity.ts'
import type { Shot } from '../src/types.ts'

const prev: Shot = {
  id: '06',
  scene: '雪坡',
  camera: '正面跟拍',
  characters: ['橘猫'],
  description: '橘猫抱住礼物。',
  dialogue: '停！',
  seconds: 3,
  video: new Blob(['mp4']),
  videoSource: 'comfyui',
  takeState: 'approved',
}
const shot: Shot = {
  id: '07',
  scene: '雪坡',
  camera: '正面跟拍',
  characters: ['橘猫'],
  description: '延续上镜的滑行动作，向左压弯。',
  dialogue: '',
  seconds: 4,
}
test('同机位连续动作可接 H3；不同人物、反打、镜头变化、手工首帧均保留独立起镜', () => {
  assert.equal(h3CanContinue(shot, prev), true)
  assert.equal(h3CanContinue({ ...shot, camera: '同机位' }, prev), true)
  assert.equal(h3CanContinue({ ...shot, firstFrame: 'auto', autoFrameKey: 'key' }, prev), true)
  for (const patch of [
    { characters: ['驯鹿'] },
    { characters: ['橘猫', '驯鹿'] },
    { camera: '侧面跟拍' },
    { scene: '院子' },
    { description: '镜头反打，继续滑行。' },
    { description: '看向路旁。' },
    { firstFrame: 'manual' },
    { videoPrompt: 'Cut to another scene' },
  ])
    assert.equal(h3CanContinue({ ...shot, ...patch }, prev), false)
  assert.equal(h3CanContinue({ ...shot, scene: '院子', s2v: { continuity: 'previous' } }, prev), false)
})

test('预演、未审、过期和拒绝版本均不接续，也不偷换成历史版本', () => {
  const issues: Partial<Shot>[] = [
    { videoSource: 'demo' },
    { takeState: 'rejected' },
    { takeState: 'pending' },
    { takeState: 'uncertain' },
    { videoOutdated: true },
    { framesOutdated: true },
    { video: new Blob() },
    { video: undefined },
    { quality: { width: 480, height: 854, duration: 3, samples: 8, warnings: ['过曝'] } },
  ]
  for (const patch of issues)
    assert.equal(h3CanContinue(shot, { ...prev, ...patch, lastApproved: prev }), false)
})

function decoder(t: TestContext, frames: number[]) {
  const player = createCanvas(96, 128)
  const events = new EventTarget()
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const times: number[] = []
  Object.assign(player, {
    videoWidth: 96,
    videoHeight: 128,
    duration: 3,
    addEventListener: events.addEventListener.bind(events),
    removeAttribute() {},
    load() {},
  })
  Object.defineProperties(player, {
    src: {
      set() {
        queueMicrotask(() => events.dispatchEvent(new Event('loadedmetadata')))
      },
    },
    currentTime: {
      set(time: number) {
        const value = frames[times.length]
        times.push(time)
        const c = player.getContext('2d')
        c.fillStyle = 'black'
        c.fillRect(0, 0, 96, 128)
        c.fillStyle = 'rgb(' + [value, value, value].join(',') + ')'
        for (let x = 0; x < 96; x += 12) c.fillRect(x, 0, 6, 128)
        queueMicrotask(() => events.dispatchEvent(new Event(value < 0 ? 'error' : 'seeked')))
      },
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: (tag: string) => (tag === 'video' ? player : createCanvas(1, 1)),
    },
  })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'document', before)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  const revoke = t.mock.method(URL, 'revokeObjectURL')
  return { times, revoke }
}

for (const [tail, expected] of [
  [190, 190],
  [0, 180],
  [30, 180],
]) {
  test('取末端清晰帧，末帧亮度 ' + tail, async (t) => {
    const { times, revoke } = decoder(t, [170, 180, tail])
    const target = { ...shot, firstFrame: 'story', storyFirst: true, keyFrame: 'middle' }
    const png = await h3ContinueFrame(target, prev, new AbortController().signal)
    assert.ok(png)
    assert.equal(png.type, 'image/png')
    const image = await loadImage(Buffer.from(await png.arrayBuffer()))
    const c = createCanvas(96, 128).getContext('2d')
    c.drawImage(image, 0, 0)
    assert.equal(c.getImageData(2, 2, 1, 1).data[0], expected)
    assert.equal(target.firstFrame, 'story')
    assert.equal(target.keyFrame, 'middle')
    assert.equal(times.length, 3)
    assert.ok(times[0] > 2.8 && times[2] < 3)
    assert.equal(revoke.mock.callCount(), 1)
  })
}

test('黑屏或损坏走原首帧；主动停止向上传递', async (t) => {
  const { revoke } = decoder(t, [0, 0, 0, -1])
  const signal = new AbortController().signal
  assert.equal(await h3ContinueFrame(shot, prev, signal), undefined)
  assert.equal(await h3ContinueFrame(shot, prev, signal), undefined)
  const controller = new AbortController()
  const result = h3ContinueFrame(shot, prev, controller.signal)
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(revoke.mock.callCount(), 3)
})
