import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Connections } from '../src/api.ts'
import { mediaAgent, mediaChoices, mediaReady, mediaSummary } from '../src/media.ts'

const connections: Connections = {
  providers: {
    codex: { ready: true, detail: '' },
    deepseek: { ready: false, detail: '' },
    gemini: { ready: true, cli: true, api: false, detail: '' },
    antigravity: { ready: true, cli: true, detail: '' },
  },
  media: { antigravityImage: true },
  models: {},
  keys: { gemini: false, deepseek: false },
}

test('旧项目按原媒体服务分别读取，新分工优先，缺省不消耗额度', () => {
  for (const kind of ['image', 'video'] as const) {
    assert.equal(mediaAgent({}, kind).provider, 'demo')
    assert.equal(mediaAgent({ media: 'gemini' }, kind).provider, 'gemini')
  }
  const saved = {
    media: 'gemini',
    mediaAgents: { image: { provider: 'antigravity' }, video: { provider: 'demo' } },
  } as const
  assert.equal(mediaAgent(saved, 'image').provider, 'antigravity')
  assert.equal(mediaAgent(saved, 'video').provider, 'demo')
})

test('Antigravity 生图仅在已检测到工具时可用，文字登录不开放视频', () => {
  const agy = { provider: 'antigravity' } as const
  assert.ok(mediaReady(agy, 'image', connections))
  assert.ok(!mediaReady(agy, 'image', { ...connections, media: undefined }))
  assert.ok(!mediaReady(agy, 'video', connections))
  assert.ok(!mediaReady({ provider: 'gemini' }, 'video', connections))
  assert.deepEqual(
    mediaChoices('video', connections).map((c) => c.provider),
    ['demo', 'comfyui', 'gemini'],
  )
})

test('服务默认值、项目模型和分辨率分别校验，避免跨任务误用', () => {
  const active = {
    ...connections,
    models: { imageModel: 'custom' },
    providers: {
      ...connections.providers,
      gemini: { ready: true, api: true, detail: '' },
    },
  }
  const image = { provider: 'gemini', model: 'gemini-nano-banana-3', resolution: '4K' } as const
  assert.ok(mediaReady(image, 'image', active))
  assert.ok(!mediaReady(image, 'video', active))
  assert.ok(!mediaReady({ ...image, resolution: undefined }, 'video', active))
  assert.ok(!mediaReady({ ...image, resolution: '4k' }, 'image', active))
  assert.match(mediaSummary(image, 'image', active), /Nano Banana 3 · 4K/)
  assert.match(mediaSummary({ provider: 'gemini' }, 'image', active), /custom/)
  assert.doesNotMatch(mediaSummary({ provider: 'gemini' }, 'video', active), /custom/)
})

test('本机图片逐个检测，不复用视频状态或改用其他模型', () => {
  const active = {
    ...connections,
    media: {
      comfyui: {
        ready: false,
        detail: '',
        images: {
          'z-image-turbo': { ready: false, detail: '文件缺失' },
          'flux-2-klein-4b': { ready: true, detail: 'ok', port: 8000 },
        },
      },
    },
  }
  const z = { provider: 'comfyui', model: 'z-image-turbo' } as const
  const klein = { provider: 'comfyui', model: 'flux-2-klein-4b' } as const
  assert.ok(!mediaReady(z, 'image', active))
  assert.ok(!mediaReady({ provider: 'comfyui' }, 'image', active))
  assert.ok(mediaReady(klein, 'image', active))
  assert.ok(!mediaReady(klein, 'video', active))
  assert.ok(!mediaReady({ ...klein, resolution: '480p' }, 'image', active))
  assert.ok(!mediaReady({ ...klein, model: 'wan2.2-ti2v-5b' }, 'image', active))
  assert.equal(mediaSummary(klein, 'image', active), 'ComfyUI 本机 · FLUX.2 Klein 4B')
  active.media.comfyui.images['z-image-turbo'].ready = true
  assert.ok(mediaReady({ provider: 'comfyui' }, 'image', active))
})

test('Codex 仅在登录并发现图片工具后可生图，ComfyUI 使用独立视频服务', () => {
  const active = {
    ...connections,
    media: { codexImage: true, comfyui: { ready: true, detail: 'ok', port: 8188 } },
  }
  const codex = { provider: 'codex' } as const
  const wan = { provider: 'comfyui', model: 'wan2.2-ti2v-5b' } as const
  assert.ok(!mediaReady(codex, 'image', connections))
  assert.ok(mediaReady(codex, 'image', active))
  assert.ok(!mediaReady(codex, 'video', active))
  assert.ok(!mediaReady({ ...codex, resolution: '1K' }, 'image', active))
  assert.ok(!mediaReady(wan, 'video', connections))
  assert.ok(mediaReady(wan, 'video', active))
  assert.ok(!mediaReady(wan, 'image', active))
  assert.ok(!mediaReady({ ...wan, resolution: '1080p' }, 'video', active))
  assert.match(mediaSummary(wan, 'video', active), /480p/)
})
