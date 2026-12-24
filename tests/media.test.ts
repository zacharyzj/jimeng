import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Connections } from '../src/api.ts'
import { loadAgentDefaults, saveAgentDefaults, loadModelDefaults } from '../src/agentSettings.ts'
import { perform, steps } from '../src/generate.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import {
  comfyVideoIssue,
  defaultVideoAgent,
  h3Model,
  h3AudioStatus,
  mediaAgent,
  mediaChoices,
  mediaReady,
  mediaSummary,
  restoredMediaAgents,
  wanAcceleration,
} from '../src/media.ts'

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

const legacyCustom = {
  provider: 'custom',
  model: 'stale-project-model',
  resolution: '2K',
  url: 'https://test.invalid/v1',
  key: 'private-key',
  references: true,
} as const

test('自定义图片 API 始终可选，模型只读跟随服务端，不能作为视频服务', () => {
  const choice = mediaChoices('image').find((c) => c.provider === 'custom')
  assert.equal(choice?.label, '自定义图片 API')
  assert.equal(choice?.ready, false)
  assert.deepEqual(choice?.models, [])
  const active: Connections = {
    ...connections,
    media: { customImage: { ready: true, detail: '可用', model: 'org/live', references: false } },
  }
  assert.deepEqual(
    mediaChoices('image', active)
      .find((c) => c.provider === 'custom')
      ?.models.map((m) => m.id),
    ['org/live'],
  )
  assert.equal(mediaSummary(legacyCustom, 'image', active), '自定义图片 API · org/live')
  assert.ok(mediaReady(legacyCustom, 'image', active))
  assert.ok(!mediaReady(legacyCustom, 'image', connections))
  assert.ok(!mediaReady(legacyCustom, 'video', active))
  assert.ok(!mediaChoices('video', active).some((c) => c.provider === 'custom'))
})

test('升级旧版网关只转换已有配置，手填参数不受模型名称影响', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let saved = ''
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (name: string) => (name === 'muxu.service-models.v2' ? saved : null) },
  })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  assert.deepEqual(loadModelDefaults(), {})
  const common = { url: 'https://custom.example/v2', references: true, size: 'ratio' }
  for (const [model, fields] of [
    ['gpt-image-2', { resolution: '4K', resolutionField: 'resolution' }],
    ['gemini-3.1-flash-lite-image', { resolution: '1K', resolutionField: 'quality' }],
    [
      'doubao-seedream-5-5',
      {
        size: 'auto',
        resolutionField: 'size',
        resolution: '2K',
        referenceField: 'image',
        omitCount: true,
        disableWatermark: true,
      },
    ],
    ['my-org/artist', {}],
  ] as const) {
    saved = JSON.stringify({
      customImage: { ...common, protocol: 'oneagent', model, resolution: '4K', apiKey: 'old-key' },
      customImageKey: 'old-key',
    })
    const expected = { ...common, protocol: 'gateway', model, ...fields }
    assert.deepEqual(loadModelDefaults(), { customImage: expected })
    saved = JSON.stringify({ customImage: expected })
    assert.deepEqual(loadModelDefaults(), { customImage: expected })
    const manual = {
      ...common,
      protocol: 'gateway',
      model,
      referenceField: 'image',
      resolutionField: 'quality',
      resolution: '2K',
    }
    saved = JSON.stringify({ customImage: manual })
    assert.deepEqual(loadModelDefaults(), { customImage: manual })
  }
})

test('恢复项目和默认图片服务时只保留自定义提供方，清理旧模型、地址和密钥', (t) => {
  const values = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const defaults = loadAgentDefaults()
  defaults.mediaAgents.image = legacyCustom
  const expected = { provider: 'custom' }
  assert.deepEqual(mediaAgent(defaults, 'image'), expected)
  assert.deepEqual(restoredMediaAgents(defaults).image, expected)
  saveAgentDefaults(defaults)
  assert.doesNotMatch([...values.values()].join(''), /private-key|test\.invalid|stale-project|2K|references/)
  assert.deepEqual(loadAgentDefaults().mediaAgents.image, expected)
  assert.deepEqual(loadAgentDefaults().mediaAgents.video, defaultVideoAgent())
})

test('自定义图片默认只发提示词，明确开启后才在批量生成里使用风格和有效同名角色图', async (t) => {
  const p = makeProject({
    title: '',
    prompt: '',
    audience: '',
    style: { ...presets[0], image: 'data:image/png;base64,AQ==' },
    ratio: '9:16',
    references: [{ name: '私有附件', type: 'image', data: 'data:image/png;base64,CA==' }],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [emptyEpisode()],
  })
  p.mediaAgents = { image: legacyCustom, video: defaultVideoAgent() }
  const person = {
    name: '云',
    kind: 'character',
    description: '雨天换装',
    variant: '常服',
  } as const
  p.assets = [
    { ...person, episodes: [], id: 'old', image: 'data:image/png;base64,Ag==', imageOutdated: true },
    { ...person, episodes: [], id: 'look', image: 'data:image/png;base64,Aw==' },
    { ...person, episodes: [], id: 'new', variant: '雨衣' },
    { id: 'place', name: '车站', description: '清晨', variant: '', kind: 'scene', episodes: [] },
  ]
  const calls: { provider: string; prompt: string; refs: { data: string }[] }[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/image')
    const body = JSON.parse(String(init.body))
    assert.deepEqual(Object.keys(body).sort(), ['prompt', 'provider', 'ratio', 'refs'])
    assert.equal(body.provider, 'custom')
    assert.doesNotMatch(JSON.stringify(body), /private-key|test\.invalid|stale-project-model|私有附件|CA==/)
    calls.push(body)
    return Response.json({ value: 'data:image/png;base64,BA==' })
  })
  const signal = new AbortController().signal
  const single = await perform(p, steps(p, 'image', 0, 'new')[0], '逆光', signal)
  assert.equal(single.assets[2].image, 'data:image/png;base64,BA==')
  assert.deepEqual(calls[0].refs, [])
  assert.match(calls[0].prompt, /逆光/)
  assert.doesNotMatch(calls[0].prompt, /图1|图2|data:image/)
  let next = p
  for (const step of steps(p, 'image', 0))
    next = await perform(next, step, '', signal, { customImageReferences: true })
  assert.equal(calls.length, 3)
  assert.match(calls[1].prompt, /图1.*图2/)
  assert.deepEqual(
    calls[1].refs.map((r) => r.data),
    [p.style.image, p.assets[1].image],
  )
  assert.deepEqual(
    calls[2].refs.map((r) => r.data),
    [p.style.image],
  )
  assert.ok(next.assets[2].image && next.assets[3].image)
})

test('旧项目按原媒体服务分别读取，新分工优先，缺省不消耗额度', () => {
  for (const kind of ['image', 'video'] as const) {
    assert.equal(mediaAgent({}, kind).provider, kind === 'video' ? 'comfyui' : 'demo')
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
    ['demo', 'comfyui', 'gemini', 'customVideo'],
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

const wan14 = { provider: 'comfyui', model: 'wan2.2-i2v-a14b-q4-k-m', resolution: '720p' } as const

test('A14B 始终只接收一张首帧，已指定时跳过 Klein，未指定时先在本机合成', async (t) => {
  const manual = 'data:image/png;base64,AQ=='
  const generated = 'data:image/png;base64,Ag=='
  const shot = {
    id: 's',
    scene: '码头',
    description: '海浪翻涌',
    camera: '固定',
    seconds: 3,
    characters: [],
    dialogue: '',
    firstFrame: manual,
  }
  const p = makeProject({
    title: '试镜',
    prompt: '',
    audience: '',
    ratio: '9:16',
    style: presets[0],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    references: [],
    episodes: [{ ...emptyEpisode(), shots: [shot] }],
  })
  p.mediaAgents = { image: { provider: 'gemini' }, video: wan14 }
  const paths: string[] = []
  const { mock } = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    paths.push(path)
    const data = JSON.parse(String(init.body))
    assert.equal(data.provider, 'comfyui')
    if (path === '/api/image') {
      assert.equal(data.model, 'flux-2-klein-4b')
      return Response.json({ value: generated })
    }
    assert.equal(path, '/api/video')
    assert.equal(data.model, wan14.model)
    assert.equal(data.lightx2v, true)
    assert.equal(data.resolution, '720p')
    assert.deepEqual(data.refs, [{ type: 'image', name: '镜头首帧', data: shot.firstFrame || generated }])
    return Response.json({ error: '模拟停止' }, { status: 400 })
  })
  const run = () =>
    perform(p, { action: 'video', id: shot.id, index: 0, label: '试镜' }, '', new AbortController().signal)
  await assert.rejects(run(), /模拟停止/)
  assert.deepEqual(paths, ['/api/video'])
  shot.firstFrame = ''
  await assert.rejects(run(), /模拟停止/)
  assert.deepEqual(paths, ['/api/video', '/api/image', '/api/video'])
  assert.equal(mock.callCount(), 3)
})

test('旧服务顶层状态仅适用于默认 5B，A14B 必须显式就绪', () => {
  const comfyui = { ready: true, detail: '5B 可用' }
  const old = { ...connections, media: { comfyui } }
  const local = mediaChoices('video', old).find((c) => c.provider === 'comfyui')!
  assert.deepEqual(
    local.models.map((m) => m.id),
    ['wan2.2-ti2v-5b', wan14.model, 'wan2.2-s2v-14b-fp8', 'minimax-h3-i2v-int8'],
  )
  assert.ok(mediaReady(defaultVideoAgent(), 'video', old))
  assert.ok(mediaReady({ provider: 'comfyui' }, 'video', old))
  assert.ok(!mediaReady(wan14, 'video', old))
  assert.match(comfyVideoIssue(comfyui, wan14.model), /A14B.*未就绪/)
  assert.match(mediaSummary(wan14, 'video', old), /Wan 2.2 I2V A14B Q4_K_M · 720p/)
  assert.doesNotMatch(mediaSummary({ ...wan14, model: 'unknown' }, 'video', old), /5B|A14B/)
})

const h3 = { provider: 'comfyui', model: h3Model.id, resolution: '480p' } as const
test('MiniMax H3 单镜沿用种子，只提交文字和一张首帧，保留镜头的 Wan 专属控制', async (t) => {
  const firstFrame = 'data:image/png;base64,AQ=='
  const shot = {
    id: 's',
    scene: '雪坡',
    description: '橘猫滑雪',
    camera: '跟拍',
    dialogue: '',
    characters: ['橘猫'],
    seconds: 3,
    firstFrame,
    lightx2v: true,
    wanEndFrame: 'data:image/png;base64,Ag==',
    s2v: { pose: new Blob(['prior']), speechStrength: 1 },
  }
  const p = makeProject({
    title: 'H3',
    prompt: '',
    audience: '',
    ratio: '9:16',
    style: presets[0],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    references: [],
    episodes: [{ ...emptyEpisode(), shots: [shot] }],
  })
  p.mediaAgents = { image: { provider: 'demo' }, video: { ...h3, resolution: '576p', lightx2v: true } }
  p.wanRouting = true
  let saved = false
  const { mock } = t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/video')
    assert.ok(saved)
    const data = JSON.parse(String(init.body))
    assert.equal(data.model, h3.model)
    assert.equal(data.resolution, '576p')
    assert.equal(data.localRun.seed, 9043)
    assert.match(data.prompt, /橘猫/)
    assert.deepEqual(data.refs, [{ type: 'image', name: '镜头首帧', data: firstFrame }])
    for (const key of ['lightx2v', 's2v', 'wanEnd', 'speech', 'h3Speech', 'pose', 'motion'])
      assert.ok(!(key in data), key)
    return Response.json({ error: '测试结束' }, { status: 400 })
  })
  await assert.rejects(
    perform(
      p,
      {
        action: 'video',
        index: 0,
        id: 's',
        label: 'H3',
        durable: true,
        localModel: h3.model,
        localSeed: 9043,
      },
      '',
      new AbortController().signal,
      {
        onLocalRun: async (s) => {
          assert.equal(s.pendingRun?.model, h3.model)
          assert.equal(s.pendingRun?.resolution, '576p')
          assert.equal(s.pendingRun?.seed, 9043)
          assert.equal(s.s2v?.pose, shot.s2v.pose)
          assert.equal(s.wanEndFrame, shot.wanEndFrame)
          saved = true
        },
      },
    ),
    /测试结束/,
  )
  assert.equal(mock.callCount(), 1)
})

test('MiniMax H3 保留三档分辨率，不继承 Wan 采样或服务状态', () => {
  const old = { ...connections, media: { comfyui: { ready: true, detail: '旧版仅有 Wan' } } }
  assert.equal(mediaReady(h3, 'video', old), false)
  assert.match(comfyVideoIssue({ ...old.media.comfyui, canStartH3: true }, h3.model), /启动.*H3/)
  const local = {
    ...connections,
    media: {
      comfyui: {
        ready: false,
        detail: '未安装 Wan',
        videos: { [h3.model]: { ready: true, detail: 'H3 可用' } },
      },
    },
  }
  const options = mediaChoices('video', local).find((c) => c.provider === 'comfyui')!
  assert.equal(options.ready, true)
  assert.deepEqual(options.models.find((m) => m.id === h3.model)?.resolutions, ['480p', '576p', '720p'])
  for (const resolution of h3Model.resolutions) {
    const video = { ...h3, resolution }
    assert.equal(mediaReady(video, 'video', local), true)
    const saved = restoredMediaAgents({ media: 'demo', mediaAgents: { image: { provider: 'demo' }, video } })
    assert.deepEqual(saved.video, video)
    assert.ok(mediaSummary(video, 'video', local).includes(resolution))
  }
  assert.equal(mediaReady({ ...h3, resolution: '1080p' }, 'video', local), false)
  assert.equal(mediaReady(defaultVideoAgent(), 'video', local), false)
  assert.equal(mediaReady(h3, 'image', local), false)
  assert.deepEqual(wanAcceleration({ ...h3, lightx2v: true }, 'video', { lightx2v: true }), {})
  assert.match(mediaSummary(h3, 'video', local), /MiniMax H3 INT8 Turbo · 480p · 8 步 · 24 fps/)
})

test('H3 配音引导需本模型明确声明，未安装引导组件仍可本机图生视频', () => {
  for (const h3Audio of [undefined, false, true]) {
    const status = { ready: true, h3Audio, detail: '已就绪' }
    const local = {
      ...connections,
      media: {
        comfyui: {
          ready: true,
          detail: '本机',
          videos: {
            [h3.model]: status,
            'wan2.2-s2v-14b-fp8': { ready: true, h3Audio: true, detail: '其他服务' },
          },
        },
      },
    }
    assert.equal(mediaReady(h3, 'video', local), true)
    const selected = mediaChoices('video', local)
      .find((c) => c.provider === 'comfyui')
      ?.models.find((m) => m.id === h3.model)
    assert.match(h3AudioStatus(selected?.status), h3Audio ? /配音引导已就绪/ : /未检测到 H3 配音引导/)
  }
  assert.doesNotMatch(h3AudioStatus({ ready: false, h3Audio: true, detail: '未启动' }), /已就绪/)
})

test('A14B 与 5B、图片模型独立判断，切换服务状态不会替换已选模型', () => {
  const small = { ready: false, detail: '缺少 5B' }
  const large = { ready: true, detail: 'A14B 可用', port: 8000 }
  const comfyui = {
    ready: false,
    detail: '缺少 5B',
    videos: { 'wan2.2-ti2v-5b': small, [wan14.model]: large },
  }
  const active = { ...connections, media: { comfyui } }
  assert.equal(mediaChoices('video', active).find((c) => c.provider === 'comfyui')?.ready, true)
  assert.ok(!mediaReady(defaultVideoAgent(), 'video', active))
  assert.ok(!mediaReady({ provider: 'comfyui' }, 'video', active))
  assert.ok(!mediaReady(wan14, 'video', active))
  assert.ok(mediaReady({ ...wan14, lightx2v: false }, 'video', active))
  Object.assign(comfyui, { lightx2v: { ready: true, detail: '加速可用', port: 8000 } })
  assert.ok(mediaReady(wan14, 'video', active))
  assert.ok(mediaReady({ ...wan14, resolution: '480p' }, 'video', active))
  assert.ok(!mediaReady({ ...wan14, resolution: '1080p' }, 'video', active))
  assert.ok(!mediaReady({ ...wan14, model: 'unknown' }, 'video', active))
  assert.ok(!mediaReady({ ...wan14, resolution: undefined }, 'image', active))
  assert.equal(mediaChoices('image', active).find((c) => c.provider === 'comfyui')?.ready, false)
  Object.assign(large, { ready: false, detail: '缺少 A14B 权重' })
  small.ready = comfyui.ready = true
  assert.ok(!mediaReady(wan14, 'video', active))
  assert.ok(mediaReady(defaultVideoAgent(), 'video', active))
  assert.equal(comfyVideoIssue(comfyui, wan14.model), '缺少 A14B 权重')
})

test('A14B 视频分辨率及独立图片选择在工作室与旧项目中持久化', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const data = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (name: string) => data.get(name) ?? null,
      setItem: (name: string, value: string) => data.set(name, value),
    },
  })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const settings = loadAgentDefaults()
  assert.deepEqual(settings.mediaAgents.video, defaultVideoAgent())
  settings.mediaAgents.image = { provider: 'comfyui', model: 'z-image-turbo' }
  settings.mediaAgents.video = wan14
  saveAgentDefaults(settings)
  const loaded = loadAgentDefaults()
  assert.deepEqual(mediaAgent(loaded, 'video'), { ...wan14, lightx2v: true })
  assert.equal(mediaAgent(loaded, 'image').model, 'z-image-turbo')
  for (const version of [undefined, 2]) {
    assert.deepEqual(restoredMediaAgents(loaded, version).video, { ...wan14, lightx2v: true })
    assert.equal(restoredMediaAgents(loaded, version).image.model, 'z-image-turbo')
  }
  settings.mediaAgents.video = { ...wan14, lightx2v: false }
  saveAgentDefaults(settings)
  assert.equal(loadAgentDefaults().mediaAgents.video.lightx2v, false)
  assert.equal(restoredMediaAgents(settings, 2).video.lightx2v, false)
  settings.mediaAgents.video = { ...h3, lightx2v: true }
  saveAgentDefaults(settings)
  assert.deepEqual(loadAgentDefaults().mediaAgents.video, h3)
  assert.deepEqual(restoredMediaAgents(settings, 2).video, h3)
  assert.deepEqual(loadAgentDefaults().mediaAgents.image.model, 'z-image-turbo')
})
