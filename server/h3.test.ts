import { strict as assert } from 'node:assert'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { h3Model, wanModel } from '../src/media.ts'
import { sizes, wanOutput } from './comfy-workflow.ts'
import { h3AudioVae, h3Files, h3Nodes, h3Workflow } from './h3-workflow.ts'

const home = mkdtempSync(join(process.cwd(), '.muxu-h3-test-'))
after(() => rmSync(home, { recursive: true, force: true }))
process.env.MUXU_STUDIO_HOME = home
const { comfyVideo, comfyStatus, localVideoStatus } = await import('./comfy.ts')
const { h3Args } = await import('./h3-service.ts')
const { generateVideo } = await import('./providers.ts')
const signal = new AbortController().signal
const frame = {
  mime_type: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
const shot = {
  model: h3Model.id,
  prompt: '背着兔子背包的橘猫抬起右爪。',
  ratio: '9:16',
  seconds: 3,
  frame,
  resolution: '480p',
}
const sample = { image: 'frame.png', seed: 84, prefix: 'muxu/clip', ...shot }
const mp4 = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex')

test('H3 所有画幅按 32 像素网格居中裁首帧并还原 480p，3/4/5 秒在 24 fps 精确裁帧', () => {
  for (const [ratio, dimensions] of Object.entries(sizes)) {
    for (const [seconds, length] of [
      [3, 73],
      [4, 107],
      [5, 124],
    ]) {
      const graph = h3Workflow({ ...sample, ratio, seconds })
      const input = graph['104'].inputs
      assert.equal(input.length, length)
      assert.equal(Number(input.width) % 32, 0)
      assert.equal(Number(input.height) % 32, 0)
      assert.ok(Number(input.width) * Number(input.height) <= 0.4 * 1024 ** 2)
      assert.deepEqual(input.first_frame, ['119', 0])
      assert.equal(graph['119'].inputs.crop, 'center')
      assert.equal(graph['119'].inputs.width, input.width)
      assert.equal(graph['119'].inputs.height, input.height)
      assert.deepEqual(graph['123'].inputs, { image: ['10', 0], batch_index: 0, length: seconds * 24 })
      assert.deepEqual([graph['124'].inputs.width, graph['124'].inputs.height], dimensions['480p'])
      assert.equal(graph['91'].inputs.fps, 24)
      assert.ok(!('audio' in graph['91'].inputs))
      assert.equal(graph['9'].inputs.steps, 8)
      assert.equal(graph['121'].inputs.lora_name, h3Files.turbo)
      assert.equal(graph['13'].inputs.type, 'minimax')
      assert.equal(graph['15'].inputs.noise_seed, sample.seed)
      assert.equal(graph[wanOutput].inputs.filename_prefix, sample.prefix)
      assert.equal(graph[wanOutput].inputs['format.codec'], 'h264')
    }
  }
  for (const input of [
    { image: '../file.png' },
    { prefix: '../output' },
    { seconds: 2 },
    { seconds: 6 },
    { seconds: 3.5 },
    { resolution: '1080p' },
    { seed: -1 },
    { ratio: 'constructor' },
  ])
    assert.throws(() => h3Workflow({ ...sample, ...input }))
})

test('H3 提升首帧和模型采样尺寸，576p 和 720p 各画幅均不需要放大交付', () => {
  const legacy = h3Workflow({ ...sample, resolution: undefined })
  assert.deepEqual(legacy, h3Workflow(sample))
  assert.deepEqual([legacy['104'].inputs.width, legacy['104'].inputs.height], [480, 864])
  for (const [ratio, medium, high] of [
    ['9:16', [576, 1024], [736, 1312]],
    ['16:9', [1024, 576], [1312, 736]],
    ['3:4', [576, 768], [736, 992]],
    ['4:3', [768, 576], [992, 736]],
    ['1:1', [576, 576], [736, 736]],
    ['21:9', [1344, 576], [1728, 736]],
  ] as const) {
    for (const resolution of ['576p', '720p']) {
      const graph = h3Workflow({ ...sample, ratio, resolution, seconds: 5 })
      const native = resolution === '576p' ? medium : high
      const output = resolution === '576p' ? medium : sizes[ratio]['720p']
      for (const id of ['119', '104'])
        assert.deepEqual([graph[id].inputs.width, graph[id].inputs.height], native)
      assert.ok(native.every((n, i) => n % 32 === 0 && n >= output[i]))
      assert.deepEqual([graph['124'].inputs.width, graph['124'].inputs.height], output)
      assert.deepEqual(graph['104'].inputs.first_frame, ['119', 0])
      assert.deepEqual(graph['91'].inputs.images, ['124', 0])
      assert.equal(graph['104'].inputs.length, 124)
      assert.equal(graph['123'].inputs.length, 120)
      assert.equal(graph['91'].inputs.fps, 24)
    }
  }
})

function info() {
  const nodes: Record<
    string,
    { input: { required: Record<string, unknown>; optional?: Record<string, unknown> } }
  > = Object.fromEntries(h3Nodes.map((name) => [name, { input: { required: {} } }]))
  nodes.UNETLoader.input.required.unet_name = [[h3Files.unet]]
  nodes.VAELoader.input.required.vae_name = [[h3Files.vae]]
  nodes.CLIPLoader.input.required = { clip_name: [[h3Files.clip]], type: [['minimax']] }
  nodes.BasicScheduler.input.required.scheduler = ['COMBO', { options: ['simple'] }]
  nodes.KSamplerSelect.input.required.sampler_name = ['COMBO', { options: ['res_multistep'] }]
  nodes.LoraLoaderModelOnly.input.required.lora_name = [[h3Files.turbo]]
  nodes.MiniMaxH3ImageToVideo.input.optional = { first_frame: ['IMAGE', {}] }
  return nodes
}
function guided() {
  const nodes = info()
  nodes.VAELoader.input.required.vae_name = ['COMBO', { options: [h3Files.vae, h3AudioVae] }]
  nodes.LoadAudio = { input: { required: { audio: ['COMBO', {}] } } }
  nodes.MiniMaxH3AddGuide = {
    input: { required: {}, optional: { audio: ['AUDIO', {}], audio_vae: ['VAE', {}] } },
  }
  return nodes
}

// Three seconds of zero-valued PCM, no microphone or external assets.
function silentWav() {
  const data = Buffer.alloc(44 + shot.seconds * 32000)
  data.write('RIFF')
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(1, 22)
  data.writeUInt32LE(16000, 24)
  data.writeUInt32LE(32000, 28)
  data.writeUInt16LE(2, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(data.length - 44, 40)
  return data
}

function mock(t: TestContext) {
  const calls: URL[] = []
  const graphs: ReturnType<typeof h3Workflow>[] = []
  const job = randomUUID()
  const services: Record<string, ReturnType<typeof info>> = { '8191': info(), '8188': info(), '8000': {} }
  const state = { calls, graphs, services, busyPort: '', lost: false, uploads: [] as File[] }
  let token = ''
  t.mock.method(globalThis, 'fetch', async (raw: string, init: RequestInit) => {
    const url = new URL(raw)
    calls.push(url)
    if (!services[url.port]) throw Error('no server')
    switch (url.pathname) {
      case '/system_stats':
        return Response.json({ system: { comfyui_version: '0.49.3' }, devices: [] })
      case '/object_info':
        return Response.json(services[url.port])
      case '/queue':
        return Response.json({
          queue_running: state.busyPort === url.port ? [[0, 'other']] : [],
          queue_pending: [],
        })
      case '/upload/image':
        state.uploads.push((init.body as FormData).get('image') as File)
        return Response.json({
          type: 'input',
          subfolder: '',
          name: ((init.body as FormData).get('image') as File).name,
        })
      case '/prompt': {
        const data = JSON.parse(String(init.body))
        token = data.prompt_id
        graphs.push(data.prompt)
        return Response.json({ prompt_id: job })
      }
      case '/history/' + job:
        if (state.lost) throw Error('disconnected')
        return Response.json({
          [job]: {
            status: { completed: true },
            outputs: {
              [wanOutput]: {
                images: [{ type: 'output', subfolder: 'muxu', filename: token + '_00001_.mp4' }],
              },
            },
          },
        })
      case '/view':
        return new Response(mp4, { headers: { 'content-type': 'video/mp4' } })
      default:
        throw Error('unexpected call')
    }
  })
  return state
}
test('H3 优先独立实例，断联后按提交编号找回原片及实际工作流，不向 8188 发送图片或任务', async (t) => {
  const ctx = mock(t)
  const localRun = { id: randomUUID(), seed: 8675309 }
  const state = await comfyStatus()
  assert.equal(state.videos?.[h3Model.id]?.port, 8191)
  assert.equal(state.videos?.[wanModel.id]?.ready, false)
  assert.equal(state.canStartH3, false)
  ctx.lost = true
  const refs = [{ type: 'image' as const, name: '首帧', data: 'data:image/png;base64,' + frame.data }]
  const request = { provider: 'comfyui', model: h3Model.id, resolution: '720p', localRun }
  await assert.rejects(
    generateVideo(shot.prompt, refs, shot.ratio, shot.seconds, {}, signal, request),
    /中断/,
  )
  ctx.lost = false
  const result = await localVideoStatus({ id: localRun.id, action: 'fetch' })
  assert.equal(result.state, 'done')
  if (result.state !== 'done') throw Error('missing completed job')
  assert.equal(result.port, 8191)
  assert.equal(result.video, 'data:video/mp4;base64,' + mp4.toString('base64'))
  assert.deepEqual(result.recipe.workflow, ctx.graphs[0])
  assert.equal(result.recipe.model, h3Model.id)
  assert.equal(result.recipe.resolution, '720p')
  assert.equal(ctx.graphs[0]['104'].inputs.width, 736)
  assert.equal(ctx.graphs[0]['104'].inputs.height, 1312)
  assert.equal(ctx.graphs[0]['124'].inputs.width, 720)
  assert.equal(ctx.graphs[0]['124'].inputs.height, 1280)
  assert.equal(ctx.graphs[0]['15'].inputs.noise_seed, localRun.seed)
  assert.equal(await comfyVideo({ ...shot, ...request }, signal), result.video)
  await assert.rejects(comfyVideo({ ...shot, localRun }, signal), /绑定/)
  assert.equal(ctx.graphs.length, 1)
  assert.ok(
    ctx.calls.every(
      (url) => url.port === '8191' || ['/system_stats', '/object_info', '/queue'].includes(url.pathname),
    ),
  )
  await localVideoStatus({ id: localRun.id, action: 'ack' })
})
test('H3 配音和首帧同端口引导，断联后恢复已提交的音频与种子记录，同编号更换音轨被拒绝', async (t) => {
  const ctx = mock(t)
  ctx.services['8188'] = guided()
  const state = (await comfyStatus()).videos?.[h3Model.id]
  assert.equal(state?.port, 8191)
  assert.equal(state?.h3Audio, true)
  assert.equal((await comfyStatus(signal, undefined, true)).videos?.[h3Model.id]?.port, 8188)
  const wav = silentWav()
  const h3Speech = wav.toString('base64')
  const localRun = { id: randomUUID(), seed: 97 }
  const refs = [{ type: 'image' as const, name: '首帧', data: 'data:image/png;base64,' + frame.data }]
  const request = { provider: 'comfyui', model: h3Model.id, resolution: '576p', localRun, h3Speech }
  ctx.lost = true
  await assert.rejects(
    generateVideo(shot.prompt, refs, shot.ratio, shot.seconds, {}, signal, request),
    /中断/,
  )
  ctx.lost = false
  const result = await localVideoStatus({ id: localRun.id, action: 'fetch' })
  assert.equal(result.state, 'done')
  if (result.state !== 'done') throw Error('missing completed job')
  assert.equal(result.port, 8188)
  assert.equal(result.recipe.resolution, '576p')
  assert.equal(result.recipe.inputs.speech, createHash('sha256').update(wav).digest('hex'))
  assert.ok(!JSON.stringify(result.recipe).includes(h3Speech))
  assert.deepEqual(
    ctx.calls.filter((c) => c.pathname === '/upload/image').map((c) => c.port),
    ['8188', '8188'],
  )
  assert.deepEqual(Buffer.from(await ctx.uploads[1].arrayBuffer()), wav)
  assert.equal(ctx.uploads[1].type, 'audio/wav')
  const graph = ctx.graphs[0]
  assert.equal(graph['104'].inputs.width, 576)
  assert.equal(graph['104'].inputs.height, 1024)
  assert.equal(graph['15'].inputs.noise_seed, localRun.seed)
  assert.equal(graph['125'].class_type, 'LoadAudio')
  assert.equal(graph['125'].inputs.audio, ctx.uploads[1].name)
  assert.equal(graph['126'].inputs.vae_name, h3AudioVae)
  assert.equal(graph['127'].class_type, 'MiniMaxH3AddGuide')
  assert.deepEqual(graph['127'].inputs, {
    positive: ['104', 0],
    latent: ['104', 1],
    audio: ['125', 0],
    audio_vae: ['126', 0],
    frame_idx: 0,
  })
  assert.deepEqual(graph['16'].inputs.conditioning, ['127', 0])
  assert.equal(await comfyVideo({ ...shot, ...request }, signal), result.video)
  wav[44] = 1
  await assert.rejects(comfyVideo({ ...shot, ...request, h3Speech: wav.toString('base64') }, signal), /绑定/)
  await assert.rejects(comfyVideo({ ...shot, ...request, h3Speech: undefined }, signal), /绑定/)
  assert.equal(ctx.graphs.length, 1)
})

test('H3 无声功能独立，缺少配音节点或权重时拒绝配音请求，不降级也不跨实例拼接', async (t) => {
  const ctx = mock(t)
  ctx.services['8191'] = guided()
  ctx.services['8188'] = guided()
  ctx.services['8191'].VAELoader.input.required.vae_name = [[h3Files.vae]]
  const h3Speech = silentWav().toString('base64')
  for (const unavailable of ['LoadAudio', 'MiniMaxH3AddGuide', 'audio_vae']) {
    const nodes = guided()
    if (unavailable === 'audio_vae') delete nodes.MiniMaxH3AddGuide.input.optional!.audio_vae
    else delete nodes[unavailable]
    ctx.services['8188'] = nodes
    const status = (await comfyStatus()).videos?.[h3Model.id]
    assert.equal(status?.ready, true)
    assert.equal(status?.h3Audio, false)
    await assert.rejects(comfyVideo({ ...shot, h3Speech }, signal), /H3 配音引导/)
  }
  assert.equal(ctx.uploads.length, 0)
  assert.equal(ctx.graphs.length, 0)
  await comfyVideo(shot, signal)
  assert.equal(ctx.uploads.length, 1)
  assert.ok(!ctx.graphs[0]['127'])
  ctx.services['8188'] = guided()
  ctx.services['8191'] = guided()
  assert.equal((await comfyStatus(signal, undefined, true)).videos?.[h3Model.id]?.port, 8191)
})

test('H3 配音仅接收镜头等长的 16 kHz 单声道 PCM，其他模型不会接收该字段', async (t) => {
  const ctx = mock(t)
  const speech = silentWav().toString('base64')
  for (const index of [20, 22, 24, 34, 40]) {
    const malformed = silentWav()
    malformed[index] += 1
    await assert.rejects(comfyVideo({ ...shot, h3Speech: malformed.toString('base64') }, signal), /16 kHz/)
  }
  await assert.rejects(comfyVideo({ ...shot, h3Speech: speech, seconds: 4 }, signal), /16 kHz/)
  await assert.rejects(comfyVideo({ ...shot, h3Speech: 'data:audio/wav;base64,' + speech }, signal), /编码/)
  await assert.rejects(comfyVideo({ ...shot, h3Speech: speech, model: wanModel.id }, signal), /H3/)
  for (const provider of ['gemini', 'comfyui'])
    await assert.rejects(
      generateVideo(shot.prompt, [], shot.ratio, shot.seconds, {}, signal, {
        provider,
        model: wanModel.id,
        h3Speech: speech,
      }),
      /H3/,
    )
  assert.equal(ctx.calls.length, 0)
})

test('H3 模型、文本编码、Turbo、VAE 和首帧节点须同端口同时可用；拒绝与其他端口抢占 GPU', async (t) => {
  const ctx = mock(t)
  delete ctx.services['8191'].LoraLoaderModelOnly
  assert.equal((await comfyStatus()).videos?.[h3Model.id]?.port, 8188)
  ctx.busyPort = '8000'
  await assert.rejects(comfyVideo(shot, signal), /8000.*任务/)
  ctx.busyPort = ''
  for (const key of ['UNETLoader', 'CLIPLoader', 'VAELoader', 'KSamplerSelect', 'MiniMaxH3ImageToVideo']) {
    const copy = info()
    delete copy[key]
    ctx.services['8188'] = copy
    assert.equal((await comfyStatus()).videos?.[h3Model.id]?.ready, false)
  }
  const copy = info()
  copy.LoraLoaderModelOnly.input.required.lora_name = [['unrelated.safetensors']]
  ctx.services['8188'] = copy
  await assert.rejects(comfyVideo(shot, signal), /缺少节点|缺少模型/)
  assert.ok(!ctx.calls.some((c) => ['/upload/image', '/prompt', '/interrupt', '/free'].includes(c.pathname)))
})
test('H3 拦截无首帧、时长越界、1080p 和 Wan 专用输入，不接收外部路径或节点', async (t) => {
  const ctx = mock(t)
  for (const change of [
    { frame: undefined },
    { seconds: 7 },
    { seconds: 3.5 },
    { resolution: '1080p' },
    { lightx2v: true },
    { endFrame: frame },
    { s2v: { speech: 'AA==' } },
  ])
    await assert.rejects(comfyVideo({ ...shot, ...change }, signal))
  await assert.rejects(
    generateVideo('测试', [], '9:16', 3, {}, signal, {
      provider: 'comfyui',
      model: h3Model.id,
      resolution: '1080p',
    }),
    /H3.*480p/,
  )
  await assert.rejects(
    generateVideo('测试', [], '9:16', 3, {}, signal, {
      provider: 'comfyui',
      model: wanModel.id,
      resolution: '576p',
    }),
    /480p 或 720p/,
  )
  assert.equal(ctx.calls.length, 0)
  const args = h3Args('inst-123.yaml', home)
  assert.equal(args[args.indexOf('--port') + 1], '8191')
  assert.equal(args[args.indexOf('--listen') + 1], '127.0.0.1')
  for (const flag of [
    '--disable-auto-launch',
    '--disable-all-custom-nodes',
    '--offline',
    '--disable-metadata',
  ])
    assert.ok(args.includes(flag))
  assert.ok(!args.includes('--whitelist-custom-nodes'))
  for (const name of ['input', 'user', 'output', 'temp'])
    assert.equal(
      args[args.indexOf('--' + name + '-directory') + 1],
      join(home, name === 'temp' ? 'scratch' : name),
    )
})
