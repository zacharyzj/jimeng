import assert from 'node:assert/strict'
import test from 'node:test'
import { activeAmbience, addAmbience } from '../src/shotAmbience.ts'
import { locateMouth, offscreen } from '../src/sound.ts'
import type { Episode } from '../src/types.ts'

const episode: Episode = {
  title: '渡口',
  outline: '',
  body: '场1-1 夜 外 海边\n环境音：海浪。',
  music: { audio: new Blob(['音乐']), volume: 0.1, prompt: '钢琴' },
  shots: ['走向码头。', '看着远处。'].map((description, i) => ({
    id: String(i),
    description,
    scene: '海边',
    camera: '近景',
    seconds: 1,
    characters: [],
    dialogue: '',
    dubbing: { audio: new Blob(['配音']), voice: 'Vivian', text: '好', narration: false },
  })),
}
const signal = new AbortController().signal
const silent = () => {}

test('单镜环境音保留独立配音，补齐本集跳过有效轨道，音效变化后仅重做过期项并保留音量', async () => {
  const first = await addAmbience(episode, 0, signal, silent)
  assert.equal(first.count, 1)
  assert.equal(first.shots[0].dubbing, episode.shots[0].dubbing)
  assert.equal(episode.shots[0].ambience, undefined)
  assert.equal(first.shots[1], episode.shots[1])
  const current = { ...episode, shots: first.shots }
  const firstTrack = activeAmbience(current, 0)!
  assert.ok(firstTrack.labels.includes('脚步'))
  assert.ok(firstTrack.audio.size > 44)
  firstTrack.volume = 0
  const all = await addAmbience(current, 'episode', signal, silent)
  assert.equal(all.count, 1)
  assert.equal(all.shots[0], first.shots[0])
  assert.ok(all.shots[1].ambience)
  const saved = { ...episode, shots: all.shots }
  assert.equal((await addAmbience(saved, 'episode', signal, silent)).count, 0)
  saved.shots[0] = { ...saved.shots[0], description: '拿起一张纸。' }
  assert.equal(activeAmbience(saved, 0), undefined)
  const refreshed = await addAmbience(saved, 'episode', signal, silent)
  assert.equal(refreshed.count, 1)
  assert.equal(refreshed.shots[0].ambience?.volume, 0)
  assert.notEqual(refreshed.shots[0].ambience?.fingerprint, firstTrack.fingerprint)
  assert.equal(refreshed.shots[1], saved.shots[1])
  assert.equal(episode.music, saved.music)
})

test('取消本集环境音合成不会写入半成品', async () => {
  const c = new AbortController()
  const job = addAmbience(episode, 'episode', c.signal, (done) => {
    if (done) c.abort()
  })
  await assert.rejects(job, { name: 'AbortError' })
  assert.ok(episode.shots.every((s) => !s.ambience))
})

test('手动嘴宽限制在整帧内且不偏移说话人的中心，画外音默认跳过口型', () => {
  assert.deepEqual(locateMouth(0.28, 0.58), { x: 0.28, y: 0.58, width: 0.08 })
  assert.deepEqual(locateMouth(0.03, 0.6, 0.4), { x: 0.03, y: 0.6, width: 0.06 })
  assert.equal(locateMouth(0.5, 0.5, 0.9)?.width, 0.45)
  for (const [x, y] of [
    [1, 0.4],
    [0.996, 0.2],
    [0.5, 0],
    [NaN, 0.4],
  ])
    assert.equal(locateMouth(x, y), undefined)
  for (const line of [
    '旁白：海风吹来',
    '林晚（画外音）：是我。',
    '林晚（V.O.）：是我。',
    'Milo（画外，惊叫，英文配音）：Meow!',
  ])
    assert.ok(offscreen(line))
  for (const line of ['林晚：我来录旁白吧。', 'Carlos: Hello.']) assert.ok(!offscreen(line))
})
