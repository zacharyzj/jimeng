import test from 'node:test'
import assert from 'node:assert/strict'
import { readCut } from '../src/cutImport.ts'
import { activeAmbience } from '../src/shotAmbience.ts'
import { startAt, playable } from '../src/sound.ts'
import { episodeSrt, subtitleCues } from '../src/subtitles.ts'
import { characterVoice } from '../src/characterVoice.ts'

const defaults = { agents: { writer: 'codex', analyst: 'demo', director: 'demo' } } as const
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0)
const mp4 = '0000ftypisom'
const wav = 'RIFF1234WAVE'
function cut(patch: Record<string, unknown> = {}, meta: Record<string, unknown> = {}) {
  const shot = {
    id: 'existing',
    scene: '雪道',
    characters: ['小鹿'],
    camera: '侧拍',
    seconds: 5,
    description: '小鹿在雪地上疾驰',
    dialogue: '小鹿：Run!',
    frame: 12,
    raw: 12,
    cut: 12,
    fx: 12,
    duration: 1.625,
    prompt: 'A reindeer gallops.',
    voice: 'Ryan',
    speaker: '小鹿',
    line: 'Run!',
    speech: 12,
    cues: [{ start: 0.25, end: 1.25, text: 'Run!\n跑！' }],
    firstFrame: 'https://example.com/file',
    ...patch,
  }
  const data = new TextEncoder().encode(
    JSON.stringify({
      id: 'existing',
      title: '奔跑',
      ratio: '9:16',
      style: '卡通雪地',
      episode: '冬天',
      body: '故事',
      outline: '测试',
      audience: '',
      assets: [],
      shots: [shot, shot],
      width: 960,
      height: 1708,
      fps: 32,
      music: 12,
      musicPrompt: 'Bells',
      agents: { writer: 'gemini' },
      ...meta,
      mediaAgents: { video: { provider: 'customVideo' } },
    }),
  )
  const size = new ArrayBuffer(4)
  new DataView(size).setUint32(0, data.length, true)
  return new Blob(['MUXUCUT1', size, data, png, mp4, mp4, wav, wav, png, mp4, mp4, wav, wav, wav])
}
test('导入独立剪辑，另建项目与镜头并保留原片、首帧、可编辑轨道和剪辑时间', async () => {
  const result = await readCut(cut(), defaults)
  assert.notEqual(result.id, 'existing')
  assert.notEqual(result.id, (await readCut(cut(), defaults)).id)
  assert.equal(result.agents.writer, 'codex')
  assert.equal(result.mediaAgents?.video.provider, 'comfyui')
  const ep = result.episodes[0]
  const [a, b] = ep.shots
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.id, 'existing')
  assert.match(a.firstFrame!, /^data:image\/png;base64,/)
  assert.equal(a.video?.type, 'video/mp4')
  assert.equal(playable(a), a.processed?.video)
  assert.equal(a.seconds, 5)
  assert.equal(startAt(ep.shots, 1), 1.625)
  assert.equal(a.dubbing?.audio.type, 'audio/wav')
  assert.deepEqual(characterVoice(result, '小鹿'), { kind: 'preset', voice: 'Ryan' })
  assert.equal(ep.music?.audio.type, 'audio/wav')
  assert.equal(activeAmbience(ep, 1)?.audio.type, 'audio/wav')
  assert.equal(subtitleCues(a, ep.subtitles)[0].text, 'Run!\n跑！')
  assert.match(episodeSrt(ep), /00:00:01,875 --> 00:00:02,875/)
  a.processed = undefined
  assert.equal(startAt(ep.shots, 1), 5)
  assert.equal(activeAmbience(ep, 1), undefined)
})
test('拒绝截断、非法索引、非媒体、伪造时长与越界字幕', async () => {
  const good = cut()
  const header = new Uint8Array(12)
  header.set(new TextEncoder().encode('MUXUCUT1'))
  header[11] = 1
  for (const broken of [
    new Blob([header]),
    good.slice(0, -1),
    new Blob([good, 'junk']),
    cut({ frame: -5 }),
    cut({ raw: 20 }),
    cut({ duration: 24 }),
    cut({ cues: [{ start: 0, end: 2, text: '字幕' }] }),
    cut({ voice: '__proto__' }),
  ]) {
    await assert.rejects(() => readCut(broken, defaults))
  }
})

test('独立工程只把来源标识用于关联，并拒绝声明完整却漏图的工程', async () => {
  const sourceId = crypto.randomUUID(),
    cutId = crypto.randomUUID()
  const p = await readCut(cut({}, { sourceId, cutId }), defaults)
  assert.equal(p.sourceProjectId, sourceId)
  assert.equal(p.cutId, cutId)
  assert.notEqual(p.id, sourceId)
  assert.notEqual(p.id, cutId)
  await assert.rejects(
    () => readCut(cut({}, { completeAssets: true, assets: [{ name: '小鹿' }] }), defaults),
    /资产图片不完整/,
  )
})
