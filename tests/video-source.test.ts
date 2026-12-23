import assert from 'node:assert/strict'
import test from 'node:test'
import { ArrayBufferTarget, Muxer } from 'webm-muxer'
import { loadAgentDefaults, saveAgentDefaults } from '../src/agentSettings.ts'
import { defaultVideoAgent, mediaReady, restoredMediaAgents } from '../src/media.ts'
import { emptyEpisode } from '../src/project.ts'
import { isPreview, markLegacyPreviews } from '../src/videoSource.ts'
import type { Shot } from '../src/types.ts'

test('新建项目默认选择本机 Wan，旧偏好只迁移离线视频，新版显式预演重启后仍生效', (t) => {
  const data = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    },
  })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const local = defaultVideoAgent()
  assert.deepEqual(local, { provider: 'comfyui', model: 'wan2.2-ti2v-5b', resolution: '480p' })
  assert.equal(mediaReady(local, 'video'), false)
  assert.deepEqual(loadAgentDefaults().mediaAgents, { image: { provider: 'demo' }, video: local })
  const legacy = {
    agents: { writer: 'antigravity' },
    mediaAgents: { image: { provider: 'codex' }, video: { provider: 'demo' } },
  }
  data.set('muxu.agent-defaults.v1', JSON.stringify(legacy))
  const migrated = loadAgentDefaults()
  assert.equal(migrated.agents.writer, 'antigravity')
  assert.equal(migrated.mediaAgents.image.provider, 'codex')
  assert.deepEqual(migrated.mediaAgents.video, local)
  migrated.mediaAgents.video = { provider: 'demo' }
  saveAgentDefaults(migrated)
  assert.deepEqual(loadAgentDefaults().mediaAgents, migrated.mediaAgents)
  data.set('muxu.agent-defaults.v2', '{')
  assert.deepEqual(loadAgentDefaults().mediaAgents.video, local)
})

test('升级旧项目只调整原有预演默认，保留独立的真实服务、分辨率和早期共享设置', () => {
  const image = { provider: 'comfyui', model: 'flux-2-klein-4b' } as const
  const p = { mediaAgents: { image, video: { provider: 'demo' } } } as const
  assert.deepEqual(restoredMediaAgents(p), { image, video: defaultVideoAgent() })
  assert.deepEqual(restoredMediaAgents(p, 2), p.mediaAgents)
  assert.deepEqual(restoredMediaAgents({ media: 'gemini' }), {
    image: { provider: 'gemini' },
    video: { provider: 'gemini' },
  })
  for (const video of [
    { provider: 'gemini', model: 'gemini-omni-1.2-flash', resolution: '1080p' },
    { ...defaultVideoAgent(), resolution: '720p' },
  ] as const)
    assert.deepEqual(restoredMediaAgents({ mediaAgents: { image, video } }), { image, video })
})

function clip(video: Blob, videoSource?: Shot['videoSource']): Shot {
  return {
    id: 'shot',
    scene: '车站',
    characters: [],
    camera: '',
    description: '',
    dialogue: '',
    seconds: 3,
    video,
    videoSource,
  }
}

function webm(width = 540, height = 960, frameRate = 12) {
  const target = new ArrayBufferTarget()
  const muxer = new Muxer({ target, video: { codec: 'V_VP8', width, height, frameRate } })
  muxer.addVideoChunkRaw(new Uint8Array(128), 'key', 0)
  muxer.finalize()
  return new Blob([target.buffer], { type: 'video/webm' })
}

test('使用实际 webm-muxer 元数据识别历史预演，保护外来文件、其他帧率和显式来源', async () => {
  const old = webm()
  const mp4 = new Blob(['mp4'], { type: 'video/mp4' })
  const preview = clip(old)
  const protectedClips = [
    clip(mp4),
    clip(webm(720, 1280)),
    clip(webm(540, 960, 24)),
    clip(new File([old], '上传.webm', { type: 'video/webm' })),
    clip(old, 'comfyui'),
    clip(old, 'gemini'),
    clip(new Blob(['webm-muxer V_VP8'], { type: 'video/webm' })),
  ]
  assert.ok(isPreview(clip(mp4, 'demo')))
  assert.ok(!isPreview(preview))
  await markLegacyPreviews([
    { ratio: '9:16', episodes: [{ ...emptyEpisode(), shots: [preview, ...protectedClips] }] },
  ])
  assert.ok(isPreview(preview))
  assert.equal(preview.video, old)
  assert.ok(protectedClips.every((shot) => !isPreview(shot)))
})

test('WebView 录制回退只认预演尺寸的无声 VP8，损坏片段不影响同项目其他镜头', async () => {
  const recorder = (extra: string) =>
    new Blob(
      [
        Buffer.from(
          '1a45dfa34282847765626d4d80864368726f6d655741864368726f6d658685565f565038b082021cba8203c0' + extra,
          'hex',
        ),
      ],
      { type: 'video/webm;codecs=vp8' },
    )
  const damaged = recorder('')
  damaged.slice = () => {
    throw Error('无法读取')
  }
  const shots = [clip(recorder('')), clip(recorder('838102')), clip(damaged)]
  await markLegacyPreviews([{ ratio: '9:16', episodes: [{ ...emptyEpisode(), shots }] }])
  assert.deepEqual(shots.map(isPreview), [true, false, false])
})
