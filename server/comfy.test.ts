import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { wan14Model, wanModel } from '../src/media.ts'
import { lightx2vFiles, wan14Files, wan14Nodes, wanFiles, wanNodes, wanOutput } from './comfy-workflow.ts'
import { generateVideo } from './providers.ts'
import { comfyImage, comfySmoke, comfyStatus, comfyVideo } from './comfy.ts'
import { imageFiles, imageNodes, type ComfyImageModel } from './comfy-image-workflow.ts'

const shot = { prompt: '清晨的河面', ratio: '9:16', seconds: 3, resolution: '480p' }
const signal = new AbortController().signal
const frame = {
  mime_type: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
// A recognized MP4 header, no decoder or real model required.
const mp4 = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex')
const job = '33333333-3333-4333-8333-333333333333'
const stats = (gb = 12) =>
  Response.json({
    system: { comfyui_version: '0.9.0' },
    devices: [{ type: 'cuda', vram_free: gb * 1024 ** 3 }],
  })
function nodes() {
  const info: Record<string, { input: { required: Record<string, unknown> } }> = Object.fromEntries(
    wanNodes.map((name) => [name, { input: { required: {} } }]),
  )
  // Cover both legacy combo inputs and current V3 option lists.
  info.UNETLoader.input.required.unet_name = [[wanFiles.unet]]
  info.CLIPLoader.input.required.clip_name = ['COMBO', { options: [wanFiles.clip] }]
  info.VAELoader.input.required.vae_name = [[wanFiles.vae]]
  return info
}

function largeNodes() {
  const info = nodes()
  delete info.UNETLoader
  delete info.Wan22ImageToVideoLatent
  for (const name of wan14Nodes) info[name] ??= { input: { required: {} } }
  info.UnetLoaderGGUF.input.required.unet_name = [[wan14Files.high, wan14Files.low]]
  info.VAELoader.input.required.vae_name = ['COMBO', { options: [wan14Files.vae] }]
  return info
}

function imageInfo(id: ComfyImageModel) {
  const data = nodes()
  delete data.SaveVideo
  for (const name of imageNodes[id]) data[name] ??= { input: { required: {} } }
  data.UNETLoader.input.required.unet_name = [[imageFiles[id].unet]]
  data.CLIPLoader.input.required.clip_name = [[imageFiles[id].clip]]
  data.VAELoader.input.required.vae_name = [[imageFiles[id].vae]]
  return Response.json(data)
}

type RequestLog = { url: URL; init: RequestInit }
type OutputFile = { filename: string; subfolder: string; type: string }
function output(file: OutputFile, key = 'videos', id = wanOutput) {
  return Response.json({ [job]: { status: { completed: true }, outputs: { [id]: { [key]: [file] } } } })
}

// Intercept every fetch, including probes, uploads and cancellation. A fixed
// server-assigned job ID deliberately differs from the client's file token.
function mockComfy(t: TestContext) {
  const calls: RequestLog[] = []
  const waits: number[] = []
  const server = {
    override: (_request: RequestLog, _file: OutputFile): Response | undefined => undefined,
    onWait: () => {},
  }
  let token = ''
  t.mock.method(timers, 'setTimeout', async (ms: number) => {
    waits.push(ms)
    if (waits.length > 5) throw Error('Unexpected polling loop')
    server.onWait()
  })
  t.mock.method(globalThis, 'fetch', async (raw: string, init: RequestInit) => {
    const url = new URL(raw)
    const request = { url, init }
    calls.push(request)
    if (url.port === '8191') return new Response(null, { status: 404 })
    if (url.pathname === '/prompt') token = JSON.parse(String(init.body)).prompt_id
    const file = { filename: token + '_00001_.mp4', subfolder: 'muxu', type: 'output' }
    const custom = server.override(request, file)
    if (custom) return custom
    switch (url.pathname) {
      case '/system_stats':
        return stats()
      case '/object_info':
        return Response.json(nodes())
      case '/upload/image': {
        const image = (init.body as FormData).get('image') as File
        return Response.json({ name: image.name, type: 'input', subfolder: '' })
      }
      case '/prompt':
        return Response.json({ prompt_id: job })
      case '/history/' + job:
        return output(file)
      case '/view':
        return new Response(mp4, { headers: { 'content-type': 'video/mp4' } })
      default:
        return new Response(null, { status: 404 })
    }
  })
  t.after(() => {
    for (const { url, init } of calls) {
      assert.ok(
        ['http://127.0.0.1:8188', 'http://127.0.0.1:8000', 'http://127.0.0.1:8191'].includes(url.origin),
      )
      assert.equal(init.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      assert.deepEqual(
        [...new Headers(init.headers).keys()].filter((k) => k !== 'content-type'),
        [],
      )
    }
  })
  const paths = () => calls.map((c) => c.url.pathname)
  const first = (path: string) => {
    const request = calls.find((c) => c.url.pathname === path)
    assert.ok(request, path)
    return request
  }
  return { calls, waits, paths, first, server }
}

test('两种本机图片模型与视频独立检测，按对应端口生成并读取本次 PNG', async (t) => {
  const { server, calls } = mockComfy(t)
  const ids: ComfyImageModel[] = ['z-image-turbo', 'flux-2-klein-4b']
  server.override = ({ url }, file) => {
    if (url.pathname === '/object_info') return imageInfo(ids[url.port === '8188' ? 0 : 1])
    if (url.pathname.startsWith('/history/'))
      return output({ ...file, filename: file.filename.replace('.mp4', '.png') }, 'images')
    if (url.pathname === '/view')
      return new Response(Buffer.from(frame.data, 'base64'), { headers: { 'content-type': 'image/png' } })
  }
  const status = await comfyStatus()
  assert.equal(status.ready, false)
  assert.equal(status.images?.[ids[0]]?.port, 8188)
  assert.equal(status.images?.[ids[1]]?.port, 8000)
  const input = { prompt: '码头', ratio: '16:9', model: ids[0], refs: [] }
  await assert.rejects(comfyImage({ ...input, refs: [frame] }, signal), /仅支持文生图/)
  assert.equal(await comfyImage(input, signal), 'data:image/png;base64,' + frame.data)
  assert.equal(
    await comfyImage({ ...input, model: ids[1], refs: [frame, frame] }, signal),
    'data:image/png;base64,' + frame.data,
  )
  assert.deepEqual(
    calls.filter((x) => x.url.pathname === '/prompt').map((x) => x.url.port),
    ['8188', '8000'],
  )
  const uploads = calls.filter((x) => x.url.pathname === '/upload/image')
  assert.deepEqual(
    uploads.map((x) => x.url.port),
    ['8000', '8000'],
  )
  assert.notEqual(
    ...(uploads.map((x) => ((x.init.body as FormData).get('image') as File).name) as [string, string]),
  )
})

test('按选定模型探测端口并转发首帧，兼容未指定型号的旧项目', async (t) => {
  const { server, calls, first } = mockComfy(t)
  server.override = ({ url }) =>
    url.port === '8000' && url.pathname === '/object_info' ? Response.json(largeNodes()) : undefined
  const status = await comfyStatus()
  assert.equal(status.port, 8188)
  assert.equal(status.videos?.[wanModel.id]?.port, 8188)
  assert.equal(status.videos?.[wan14Model.id]?.port, 8000)
  const ref = { name: '首帧', type: 'image' as const, data: 'data:image/png;base64,' + frame.data }
  const request = { provider: 'comfyui', model: wan14Model.id, resolution: '480p', lightx2v: false }
  await generateVideo(shot.prompt, [ref], shot.ratio, shot.seconds, {}, signal, request)
  assert.equal(first('/upload/image').url.port, '8000')
  const graph = JSON.parse(String(first('/prompt').init.body)).prompt
  assert.equal(graph['8'].class_type, 'WanImageToVideo')
  assert.deepEqual(
    Object.values(graph)
      .filter((n: any) => n.class_type === 'UnetLoaderGGUF')
      .map((n: any) => n.inputs.unet_name),
    [wan14Files.high, wan14Files.low],
  )
  await generateVideo(shot.prompt, [], shot.ratio, shot.seconds, {}, signal, { provider: 'comfyui' })
  assert.deepEqual(
    calls.filter((c) => c.url.pathname === '/prompt').map((c) => c.url.port),
    ['8000', '8188'],
  )
})

test('LightX2V 必须在同一端口有两份 LoRA 和完整 A14B，缺失时阻止上传并保留标准模式', async (t) => {
  const { server, first, paths } = mockComfy(t)
  const available = [lightx2vFiles.low] as string[]
  server.override = ({ url }) => {
    if (url.pathname !== '/object_info') return
    const info = largeNodes()
    info.LoraLoaderModelOnly = {
      input: {
        required: {
          lora_name: ['COMBO', { options: url.port === '8000' ? available : [lightx2vFiles.high] }],
        },
      },
    }
    return Response.json(info)
  }
  const status = await comfyStatus()
  assert.equal(status.videos?.[wan14Model.id]?.ready, true)
  assert.equal(status.lightx2v?.ready, false)
  const request = { provider: 'comfyui', model: wan14Model.id, lightx2v: true }
  const ref = { name: '首帧', type: 'image' as const, data: 'data:image/png;base64,' + frame.data }
  const run = (data: object) => generateVideo(shot.prompt, [ref], shot.ratio, shot.seconds, {}, signal, data)
  await assert.rejects(run({ ...request, lightx2v: 'true' }), /LightX2V/)
  await assert.rejects(run({ ...request, model: wanModel.id }), /LightX2V/)
  await assert.rejects(run(request), /comfy:lightx2v/)
  await assert.rejects(run({ provider: 'comfyui', model: wan14Model.id }), /comfy:lightx2v/)
  assert.ok(!paths().includes('/upload/image'))
  available.push(lightx2vFiles.high)
  assert.equal((await comfyStatus()).lightx2v?.port, 8000)
  await run({ provider: 'comfyui', model: wan14Model.id })
  assert.equal(first('/upload/image').url.port, '8000')
  const graph = JSON.parse(String(first('/prompt').init.body)).prompt
  assert.equal(graph['9'].inputs.steps, 4)
  assert.equal(graph['19'].inputs.lora_name, lightx2vFiles.low)
})

test('A14B 必须有首帧和两份权重，任一缺失都不能改用 5B', async (t) => {
  const { server, paths } = mockComfy(t)
  const input = { ...shot, model: wan14Model.id }
  await assert.rejects(comfyVideo(input, signal), /A14B.*首帧/)
  await assert.rejects(comfyVideo({ ...input, model: 'other', frame }, signal), /不支持/)
  assert.equal(paths().length, 0)
  await assert.rejects(comfyVideo({ ...input, frame }, signal), /UnetLoaderGGUF.*comfy:14b/)
  const info = largeNodes()
  server.override = ({ url }) => (url.pathname === '/object_info' ? Response.json(info) : undefined)
  const status = await comfyStatus()
  assert.equal(status.ready, false)
  assert.equal(status.videos?.[wan14Model.id]?.ready, true)
  for (const [available, missing] of [
    [wan14Files.high, wan14Files.low],
    [wan14Files.low, wan14Files.high],
  ]) {
    info.UnetLoaderGGUF.input.required.unet_name = [[available]]
    await assert.rejects(
      comfyVideo({ ...input, frame }, signal),
      (e: Error) => e.message.includes(missing) && !e.message.includes(available),
    )
  }
  assert.ok(paths().every((p) => p === '/system_stats' || p === '/object_info'))
})

test('优先使用就绪的 8188，节点不全时改用 8000，并提示显存不足', async (t) => {
  const { server, calls } = mockComfy(t)
  const ready = await comfyStatus()
  assert.equal(ready.port, 8188)
  assert.equal(ready.model, wanModel.id)
  assert.equal(ready.ready, true)
  assert.doesNotMatch(ready.detail, /不足/)
  const old = nodes()
  delete old.SaveVideo
  server.override = ({ url }) =>
    url.pathname === '/object_info' && url.port === '8188'
      ? Response.json(old)
      : url.pathname === '/system_stats'
        ? stats(5)
        : undefined
  const fallback = await comfyStatus()
  assert.equal(fallback.port, 8000)
  assert.equal(fallback.ready, true)
  assert.match(fallback.detail, /显存不足/)
  assert.ok(calls.every((c) => ['/object_info', '/system_stats'].includes(c.url.pathname)))
})

test('未启动、其他本机服务、缺少节点或模型时均不提交生成请求', async (t) => {
  const { server, paths } = mockComfy(t)
  server.override = ({ url }) => {
    if (url.port === '8188') throw Error('private connection refused')
    return Response.json({ other: 'private' })
  }
  assert.equal((await comfyStatus()).ready, false)
  await assert.rejects(comfyVideo(shot, signal), /未检测到本机 ComfyUI/)
  const incomplete = nodes()
  delete incomplete.CreateVideo
  server.override = ({ url }) => (url.pathname === '/object_info' ? Response.json(incomplete) : undefined)
  assert.match((await comfyStatus()).detail, /缺少节点.*CreateVideo/)
  const missing = nodes()
  missing.VAELoader.input.required.vae_name = [['another.safetensors']]
  missing.CLIPLoader.input.required.clip_name = ['COMBO', { options: [] }]
  server.override = ({ url }) => (url.pathname === '/object_info' ? Response.json(missing) : undefined)
  const state = await comfyStatus()
  assert.equal(state.ready, false)
  assert.ok(state.detail.includes(wanFiles.vae) && state.detail.includes(wanFiles.clip))
  assert.ok(!state.detail.includes(wanFiles.unet))
  await assert.rejects(comfyVideo({ ...shot, frame }, signal), /缺少模型/)
  assert.ok(paths().every((p) => p === '/system_stats' || p === '/object_info'))
})

test('图生视频仅向已通过探测的端口提交首帧和工作流，轮询本次任务并下载匹配的 MP4', async (t) => {
  const { server, first, paths, calls, waits } = mockComfy(t)
  let pending = true
  server.override = ({ url }, file) => {
    if (url.port === '8188') return new Response(null, { status: 404 })
    if (url.pathname === '/history/' + job && pending) {
      pending = false
      return Response.json({ other: { outputs: { [wanOutput]: { videos: [file] } } } })
    }
  }
  const result = await comfyVideo({ ...shot, frame }, signal)
  assert.equal(result, 'data:video/mp4;base64,' + mp4.toString('base64'))
  const form = first('/upload/image').init.body as FormData
  const uploaded = form.get('image') as File
  assert.equal(form.get('type'), 'input')
  assert.equal(uploaded.type, frame.mime_type)
  assert.equal(Buffer.from(await uploaded.arrayBuffer()).toString('base64'), frame.data)
  assert.equal(first('/upload/image').init.method, 'POST')
  const submission = first('/prompt').init
  assert.equal(submission.method, 'POST')
  const { prompt_id: token, prompt } = JSON.parse(String(submission.body))
  assert.match(token, /^[a-f0-9-]{36}$/)
  assert.equal(uploaded.name, 'muxu_' + token + '.png')
  assert.equal(prompt[wanOutput].inputs.filename_prefix, 'muxu/' + token)
  assert.ok(
    Object.values(prompt).some((n: any) => n.class_type === 'LoadImage' && n.inputs.image === uploaded.name),
  )
  assert.ok(
    Object.values(prompt).some(
      (n: any) => n.class_type === 'CLIPTextEncode' && n.inputs.text === shot.prompt,
    ),
  )
  assert.deepEqual(waits, [1600])
  assert.deepEqual(
    paths().filter((p) => !['/object_info', '/system_stats'].includes(p)),
    ['/upload/image', '/prompt', '/history/' + job, '/history/' + job, '/view'],
  )
  assert.ok(calls.every((c) => c.url.port === '8000' || c.url.pathname === '/system_stats'))
  assert.deepEqual(Object.fromEntries(first('/view').url.searchParams), {
    filename: token + '_00001_.mp4',
    type: 'output',
    subfolder: 'muxu',
  })
})

test('文生视频与本地快速诊断都可识别原生视频输出，不上传首帧', async (t) => {
  const { server, calls, paths } = mockComfy(t)
  for (const key of ['images', 'gifs']) {
    server.override = ({ url }, file) =>
      url.pathname.startsWith('/history/') ? output(file, key) : undefined
    const result = key === 'images' ? await comfyVideo(shot, signal) : await comfySmoke(signal)
    assert.deepEqual(result, key === 'images' ? 'data:video/mp4;base64,' + mp4.toString('base64') : mp4)
  }
  assert.ok(!paths().includes('/upload/image'))
  const steps = calls
    .filter((c) => c.url.pathname === '/prompt')
    .map((c) => {
      const graph = JSON.parse(String(c.init.body)).prompt
      return Object.values(graph).find((n: any) => n.class_type === 'KSampler') as {
        inputs: { steps: number }
      }
    })
  assert.deepEqual(
    steps.map((n) => n.inputs.steps),
    [30, 2],
  )
})

test('未确认上传文件或收到无效任务编号时停止，不访问服务器提供的地址', async (t) => {
  const { server, paths } = mockComfy(t)
  await assert.rejects(comfyVideo({ ...shot, frame: { ...frame, mime_type: 'video/mp4' } }, signal), /首帧/)
  assert.ok(!paths().includes('/upload/image'))
  server.override = ({ url }) =>
    url.pathname === '/upload/image'
      ? Response.json({ name: '../private.png', type: 'input', subfolder: '' })
      : undefined
  await assert.rejects(comfyVideo({ ...shot, frame }, signal), /上传未确认/)
  assert.ok(!paths().includes('/prompt'))
  server.override = ({ url }) =>
    url.pathname === '/prompt' ? Response.json({ prompt_id: 'https://other.invalid' }) : undefined
  await assert.rejects(comfyVideo(shot, signal), /任务编号/)
  assert.equal(paths().at(-1), '/prompt')
})

test('只接受本次保存节点在指定子目录内输出的 MP4 文件', async (t) => {
  const { server, paths } = mockComfy(t)
  for (const scenario of ['wrong-node', 'traversal', 'foreign', 'webm', 'subfolder', 'type']) {
    server.override = ({ url }, file) => {
      if (!url.pathname.startsWith('/history/')) return
      if (scenario === 'wrong-node') return output(file, 'videos', 'other')
      if (scenario === 'traversal') file.filename = file.filename.replace('_00001_', '_../other')
      if (scenario === 'foreign') file.filename = 'other_00001_.mp4'
      if (scenario === 'webm') file.filename = file.filename.replace('.mp4', '.webm')
      if (scenario === 'subfolder') file.subfolder = 'others'
      if (scenario === 'type') file.type = 'temp'
      return output(file)
    }
    await assert.rejects(comfyVideo(shot, signal), /未找到本次/)
  }
  assert.ok(!paths().includes('/view'))
})

test('拒绝响应类型错误、文件过大、伪装 MP4 的 AVIF 和中断的下载，隐藏底层错误', async (t) => {
  const { server } = mockComfy(t)
  const avif = Buffer.from(mp4)
  avif.write('avif', 8, 'ascii')
  for (const body of [
    new Response(mp4, { headers: { 'Content-Type': 'image/png' } }),
    new Response(mp4, { headers: { 'Content-Length': String(129 * 1024 * 1024) } }),
    new Response(avif, { headers: { 'Content-Type': 'video/mp4' } }),
    new Response(new Uint8Array(100)),
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(Error('private path'))
        },
      }),
    ),
  ]) {
    server.override = ({ url }) => (url.pathname === '/view' ? body : undefined)
    await assert.rejects(
      comfyVideo(shot, signal),
      (e: Error) => /ComfyUI|本机|视频/.test(e.message) && !e.message.includes('private'),
    )
  }
})

test('用户取消时只取消服务端确认的指定任务，取消接口不可用也不全局中断', async (t) => {
  const { server, first, paths } = mockComfy(t)
  await assert.rejects(comfyVideo(shot, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(paths(), [])
  const controller = new AbortController()
  server.override = ({ url }) => (url.pathname.startsWith('/history/') ? Response.json({}) : undefined)
  server.onWait = () => controller.abort()
  await assert.rejects(comfyVideo(shot, controller.signal), { name: 'AbortError' })
  const cancel = '/api/jobs/' + job + '/cancel'
  assert.equal(first(cancel).init.method, 'POST')
  assert.equal(first(cancel).init.signal?.aborted, false)
  assert.deepEqual(paths().slice(paths().indexOf('/prompt')), ['/prompt', '/history/' + job, cancel])
})

for (const [kind, minutes] of [
  ['图片', 60],
  ['视频', 90],
] as const) {
  test('ComfyUI ' + kind + '超时后只取消当前任务并提示等待时长', async (t) => {
    const { server, paths } = mockComfy(t)
    const timer = new AbortController()
    const timeout = AbortSignal.timeout
    t.mock.method(AbortSignal, 'timeout', (ms: number) =>
      ms === minutes * 60_000 ? timer.signal : timeout(ms),
    )
    server.override = ({ url }) => {
      if (kind === '图片' && url.pathname === '/object_info') return imageInfo('z-image-turbo')
      if (url.pathname.startsWith('/history/')) return Response.json({})
    }
    server.onWait = () => timer.abort(new DOMException('timeout', 'TimeoutError'))
    const task =
      kind === '图片'
        ? comfyImage({ model: 'z-image-turbo', prompt: '码头', ratio: '16:9', refs: [] }, signal)
        : comfyVideo(shot, signal)
    await assert.rejects(task, new RegExp('ComfyUI ' + kind + '生成等待超时.*' + minutes + ' 分钟'))
    assert.equal(paths().at(-1), '/api/jobs/' + job + '/cancel')
    assert.equal(signal.aborted, false)
  })
}

test('显存溢出和节点错误给出可操作提示，不向用户回传服务端诊断或首帧路径', async (t) => {
  const { server, paths } = mockComfy(t)
  for (const issue of ['torch.OutOfMemoryError', 'CUDA out of memory', 'generic']) {
    server.override = ({ url }) =>
      url.pathname.startsWith('/history/')
        ? Response.json({
            [job]: {
              status: {
                status_str: 'error',
                messages: [['execution_error', { exception_message: issue + ' private path' }]],
              },
            },
          })
        : undefined
    await assert.rejects(comfyVideo(shot, signal), (e: Error) => {
      assert.match(e.message, issue === 'generic' ? /本机视频生成失败/ : /显存.*480p/)
      assert.doesNotMatch(e.message, /private|torch|CUDA/)
      return true
    })
  }
  assert.ok(!paths().includes('/view'))
})
