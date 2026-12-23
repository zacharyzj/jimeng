import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  lightx2vFiles,
  wan14Files,
  wan14Nodes,
  wanFiles,
  wanNodes,
  wanOutput,
  type wanWorkflow,
} from '../server/comfy-workflow.ts'
import { generateVideo } from '../server/providers.ts'
import { perform } from '../src/generate.ts'
import { wan14Model, wanModel } from '../src/media.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import type { MediaAgent, Project, Shot } from '../src/types.ts'

const firstFrame =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const mp4 = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex')
type Graph = ReturnType<typeof wanWorkflow>

function project() {
  const shots: Shot[] = ['车门缓慢关闭', '列车驶离站台'].map((description, index) => ({
    id: 's' + index,
    scene: '站台',
    characters: [],
    camera: '固定镜头',
    description,
    dialogue: '',
    seconds: 3,
    firstFrame,
  }))
  const p = makeProject({
    title: '发车',
    audience: '',
    prompt: '',
    references: [],
    ratio: '9:16',
    style: presets[0],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [{ ...emptyEpisode(), shots }],
  })
  p.mediaAgents!.video = { provider: 'comfyui', model: wan14Model.id, resolution: '480p' }
  return p
}

// Both Wan models and both adapters are available in this synthetic installation.
function objectInfo() {
  const info = Object.fromEntries(
    [...wanNodes, ...wan14Nodes, 'LoraLoaderModelOnly'].map((name) => [
      name,
      { input: { required: {} as Record<string, string[][]> } },
    ]),
  )
  info.UNETLoader.input.required.unet_name = [[wanFiles.unet]]
  info.UnetLoaderGGUF.input.required.unet_name = [[wan14Files.high, wan14Files.low]]
  info.CLIPLoader.input.required.clip_name = [[wanFiles.clip, wan14Files.clip]]
  info.VAELoader.input.required.vae_name = [[wanFiles.vae, wan14Files.vae]]
  info.LoraLoaderModelOnly.input.required.lora_name = [[lightx2vFiles.high, lightx2vFiles.low]]
  return info
}

function mockRender(t: TestContext) {
  const requests: MediaAgent[] = []
  const graphs: Graph[] = []
  let job = ''
  // Bridge the actual UI payload to the production provider. Only HTTP and
  // the final data URL conversion are mocked, with no network fallback.
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/video') {
      const data = JSON.parse(String(init.body))
      assert.equal(data.provider, 'comfyui')
      assert.deepEqual(data.refs, [{ type: 'image', name: '镜头首帧', data: firstFrame }])
      requests.push(data)
      const value = await generateVideo(
        data.prompt,
        data.refs,
        data.ratio,
        data.seconds,
        {},
        init.signal!,
        data,
      )
      return Response.json({ value })
    }
    if (path === 'data:video/mp4;base64,' + mp4.toString('base64'))
      return new Response(mp4, { headers: { 'content-type': 'video/mp4' } })
    const url = new URL(path)
    assert.match(url.origin, /^http:\/\/127\.0\.0\.1:(8188|8000)$/)
    switch (url.pathname) {
      case '/system_stats':
        return Response.json({ system: { comfyui_version: 'test' }, devices: [] })
      case '/object_info':
        return Response.json(objectInfo())
      case '/upload/image':
        return Response.json({
          name: ((init.body as FormData).get('image') as File).name,
          type: 'input',
          subfolder: '',
        })
      case '/prompt': {
        const { prompt_id, prompt } = JSON.parse(String(init.body))
        job = prompt_id
        graphs.push(prompt)
        return Response.json({ prompt_id })
      }
      case '/history/' + job: {
        const file = { filename: job + '_00001_.mp4', subfolder: 'muxu', type: 'output' }
        return Response.json({
          [job]: { status: { completed: true }, outputs: { [wanOutput]: { videos: [file] } } },
        })
      }
      case '/view':
        return new Response(mp4, { headers: { 'content-type': 'video/mp4' } })
      default:
        assert.fail('意外请求 ' + path)
    }
  })
  return async (p: Project, index: number, steps: 4 | 20 | 30, instruction = '') => {
    const shots = p.episodes[0].shots
    const step = { action: 'video' as const, index: 0, id: shots[index].id, label: '生成镜头' }
    const next = await perform(p, step, instruction, new AbortController().signal)
    const result = next.episodes[0].shots[index]
    assert.equal(result.videoSource, 'comfyui')
    assert.equal(result.video?.size, mp4.length)
    assert.notEqual(result.video, shots[index].video)
    assert.equal(result.lightx2v, shots[index].lightx2v)
    assert.equal(result.videoLightx2v, steps === 30 ? undefined : steps === 4)
    assert.equal(next.episodes[0].shots[1 - index], shots[1 - index])
    assert.equal(requests.length, 1)
    assert.equal(graphs.length, 1)
    const request = requests.pop()!
    const graph = graphs.pop()!
    assert.equal(request.model, steps === 30 ? wanModel.id : wan14Model.id)
    assert.equal(request.lightx2v, result.videoLightx2v)
    const nodes = Object.values(graph)
    const loras = nodes.filter((node) => node.class_type === 'LoraLoaderModelOnly')
    assert.deepEqual(
      loras.map((n) => n.inputs.lora_name),
      steps === 4 ? [lightx2vFiles.high, lightx2vFiles.low] : [],
    )
    const ranges = nodes
      .filter((node) => node.class_type === 'KSamplerAdvanced')
      .map(({ inputs }) => [inputs.steps, inputs.start_at_step, inputs.end_at_step])
    if (steps === 30) {
      assert.deepEqual(ranges, [])
      assert.equal(graph['9'].class_type, 'KSampler')
      assert.equal(graph['9'].inputs.steps, 30)
    } else {
      assert.deepEqual(ranges, [
        [steps, 0, steps / 2],
        [steps, steps / 2, steps],
      ])
      assert.deepEqual(graph['4'].inputs.model, [steps === 4 ? '18' : '1', 0])
      assert.deepEqual(graph['16'].inputs.model, [steps === 4 ? '19' : '15', 0])
    }
    return next
  }
}

test('A14B 默认 2+2 步，单镜改为 10+10 步后重生成仍沿用，其他镜头保持加速', async (t) => {
  const render = mockRender(t)
  let p = await render(project(), 0, 4)
  p.episodes[0].shots[0].lightx2v = false
  assert.equal(p.episodes[0].shots[0].videoLightx2v, true)
  p = await render(p, 0, 20, '改为缓慢推近')
  p = await render(p, 1, 4)
  await render(p, 0, 20)
})

test('项目显式标准时单镜优先，移除覆盖后恢复项目的 20 步', async (t) => {
  const render = mockRender(t)
  let p = project()
  p.mediaAgents!.video.lightx2v = false
  p.episodes[0].shots[0].lightx2v = true
  p = await render(p, 0, 4)
  p = await render(p, 1, 20)
  delete p.episodes[0].shots[0].lightx2v
  await render(p, 0, 20)
})

test('切换至 5B 后两种镜头偏好都不改变 30 步采样，新视频清除旧的 A14B 模式', async (t) => {
  const render = mockRender(t)
  let p = project()
  p.episodes[0].shots[0].lightx2v = true
  p.episodes[0].shots[1].lightx2v = false
  p = await render(p, 0, 4)
  p = await render(p, 1, 20)
  p.mediaAgents!.video = { provider: 'comfyui', model: wanModel.id, lightx2v: true }
  p = await render(p, 0, 30)
  await render(p, 1, 30)
})
