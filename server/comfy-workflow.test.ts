import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  lightx2vFiles,
  wan14Files,
  wan14Model,
  wan14Nodes,
  wanFiles,
  wanNodes,
  wanOutput,
  wanSmokeWorkflow,
  wanWorkflow,
} from './comfy-workflow.ts'

const shot = { prompt: '沿着清晨的河面前进', ratio: '9:16', seconds: 5, seed: 123 }
const i2v = { ...shot, model: wan14Model, image: 'muxu_first.webp', prefix: 'muxu/abc-123' }
type Graph = ReturnType<typeof wanWorkflow>
function inputs(graph: Graph, name: string) {
  const node = Object.values(graph).find((n) => n.class_type === name)
  assert.ok(node, name)
  return node.inputs
}

test('Wan 同一套模型支持纯文字和单首帧，图中每条连线都指向本次节点', () => {
  const text = wanWorkflow(shot)
  assert.equal(inputs(text, 'UNETLoader').unet_name, wanFiles.unet)
  assert.equal(inputs(text, 'CLIPLoader').clip_name, wanFiles.clip)
  assert.equal(inputs(text, 'VAELoader').vae_name, wanFiles.vae)
  assert.equal(inputs(text, 'KSampler').seed, shot.seed)
  assert.ok(!Object.values(text).some((node) => node.class_type === 'LoadImage'))
  assert.ok(!('start_image' in inputs(text, 'Wan22ImageToVideoLatent')))
  const graph = wanWorkflow({ ...shot, image: 'muxu_9fc9-413c-48d8.png', prefix: 'video/muxu_483' })
  const link = inputs(graph, 'Wan22ImageToVideoLatent').start_image
  assert.ok(Array.isArray(link))
  const first = graph[link[0]]
  assert.equal(first.class_type, 'ImageFromBatch')
  assert.equal(first.inputs.batch_index, 0)
  assert.equal(first.inputs.length, 1)
  assert.ok(Array.isArray(first.inputs.image))
  const source = graph[first.inputs.image[0]]
  assert.equal(source.class_type, 'LoadImage')
  assert.equal(source.inputs.image, 'muxu_9fc9-413c-48d8.png')
  assert.deepEqual(new Set(wanNodes), new Set(Object.values(graph).map((n) => n.class_type)))
  const output = graph[wanOutput]
  assert.equal(output.class_type, 'SaveVideo')
  assert.equal(output.inputs.filename_prefix, 'video/muxu_483')
  assert.equal(output.inputs.format, 'mp4')
  assert.equal(output.inputs.codec, 'h264')
  assert.equal(output.inputs['format.codec'], 'h264')
  const visited = new Set<string>()
  function visit(id: string) {
    if (visited.has(id)) return
    assert.ok(graph[id])
    visited.add(id)
    for (const v of Object.values(graph[id].inputs)) {
      if (Array.isArray(v)) {
        assert.equal(v[1], 0)
        visit(v[0])
      }
    }
  }
  visit(wanOutput)
  assert.equal(visited.size, Object.keys(graph).length)
})

test('单首帧保留画面锚点，只有明确行走的镜头增加防滑步约束', () => {
  const moving = wanWorkflow({ ...shot, image: 'first.png', prompt: 'Bearers march forward, steady gait.' })
  const still = wanWorkflow({ ...shot, prompt: '固定机位，寂静走廊' })
  assert.equal(inputs(moving, 'KSampler').cfg, 4)
  assert.equal(inputs(moving, 'ModelSamplingSD3').shift, 5)
  assert.equal(inputs(still, 'KSampler').cfg, 5)
  assert.match(String(moving['6'].inputs.text), /五官漂移.*滑步/)
  assert.doesNotMatch(String(still['6'].inputs.text), /滑步/)
})

test('A14B 两个 GGUF 依次采样，正负条件与首帧潜变量均取自 WanImageToVideo', () => {
  const graph = wanWorkflow(i2v)
  const nodes = Object.values(graph)
  assert.equal(wan14Model, 'wan2.2-i2v-a14b-q4-k-m')
  assert.equal(wan14Files.high, 'Wan2.2-I2V-A14B-HighNoise-Q4_K_M.gguf')
  assert.equal(wan14Files.low, 'Wan2.2-I2V-A14B-LowNoise-Q4_K_M.gguf')
  assert.equal(wan14Files.clip, wanFiles.clip)
  assert.equal(wan14Files.vae, 'wan_2.1_vae.safetensors')
  assert.deepEqual(new Set(wan14Nodes), new Set(nodes.map((n) => n.class_type)))
  for (const name of ['UnetLoaderGGUF', 'KSamplerAdvanced', 'ModelSamplingSD3'])
    assert.equal(nodes.filter((n) => n.class_type === name).length, 2)
  for (const name of ['CLIPLoader', 'VAELoader', 'WanImageToVideo'])
    assert.equal(nodes.filter((n) => n.class_type === name).length, 1)
  for (const name of ['UNETLoader', 'KSampler', 'Wan22ImageToVideoLatent'])
    assert.ok(!wan14Nodes.includes(name))

  // Walk backwards from the file to verify that both experts actually run.
  const visited = new Set([wanOutput])
  function from(node: Graph[string], field: string, type: string, port = 0) {
    const link = node.inputs[field]
    assert.ok(Array.isArray(link), field)
    assert.equal(link[1], port)
    const source = graph[link[0]]
    assert.equal(source.class_type, type)
    visited.add(link[0])
    return source
  }
  const save = graph[wanOutput]
  assert.equal(save.inputs.filename_prefix, i2v.prefix)
  assert.equal(save.inputs['format.codec'], 'h264')
  const video = from(save, 'video', 'CreateVideo')
  const scale = from(video, 'images', 'ImageScale')
  const trim = from(scale, 'image', 'ImageFromBatch')
  const decode = from(trim, 'image', 'VAEDecodeTiled')
  const low = from(decode, 'samples', 'KSamplerAdvanced')
  const high = from(low, 'latent_image', 'KSamplerAdvanced')
  const conditioning = from(high, 'latent_image', 'WanImageToVideo', 2)
  const first = from(conditioning, 'start_image', 'ImageFromBatch')
  assert.equal(first.inputs.length, 1)
  assert.equal(first.inputs.batch_index, 0)
  assert.equal(from(first, 'image', 'LoadImage').inputs.image, i2v.image)
  const vae = from(conditioning, 'vae', 'VAELoader')
  assert.equal(vae.inputs.vae_name, wan14Files.vae)
  assert.equal(from(decode, 'vae', 'VAELoader'), vae)
  const positive = from(conditioning, 'positive', 'CLIPTextEncode')
  const negative = from(conditioning, 'negative', 'CLIPTextEncode')
  assert.equal(positive.inputs.text, i2v.prompt)
  assert.match(String(negative.inputs.text), /五官漂移/)
  const encoder = from(positive, 'clip', 'CLIPLoader')
  assert.equal(encoder.inputs.clip_name, wan14Files.clip)
  assert.equal(encoder.inputs.type, 'wan')
  assert.equal(from(negative, 'clip', 'CLIPLoader'), encoder)
  for (const [sampler, file] of [
    [high, wan14Files.high],
    [low, wan14Files.low],
  ] as const) {
    const patch = from(sampler, 'model', 'ModelSamplingSD3')
    assert.equal(patch.inputs.shift, 8)
    assert.equal(from(patch, 'model', 'UnetLoaderGGUF').inputs.unet_name, file)
    assert.equal(from(sampler, 'positive', 'WanImageToVideo'), conditioning)
    assert.equal(from(sampler, 'negative', 'WanImageToVideo', 1), conditioning)
    assert.equal(sampler.inputs.steps, 20)
    assert.equal(sampler.inputs.cfg, 3.5)
    assert.equal(sampler.inputs.sampler_name, 'euler')
    assert.equal(sampler.inputs.scheduler, 'simple')
  }
  assert.equal(high.inputs.noise_seed, i2v.seed)
  assert.equal(high.inputs.add_noise, 'enable')
  assert.equal(high.inputs.start_at_step, 0)
  assert.equal(high.inputs.end_at_step, 10)
  assert.equal(high.inputs.return_with_leftover_noise, 'enable')
  assert.equal(low.inputs.add_noise, 'disable')
  assert.equal(low.inputs.start_at_step, high.inputs.end_at_step)
  assert.equal(low.inputs.end_at_step, 20)
  assert.equal(low.inputs.return_with_leftover_noise, 'disable')
  assert.equal(visited.size, nodes.length)
})

test('LightX2V 分别为高低噪声加载对应 LoRA，使用 2+2 步，保持帧数与输出画幅', () => {
  const plain = wanWorkflow(i2v)
  const fast = wanWorkflow({ ...i2v, lightx2v: true })
  assert.equal(plain['9'].inputs.steps, 20)
  assert.ok(!Object.values(plain).some((n) => n.class_type === 'LoraLoaderModelOnly'))
  for (const [sampler, sd, adapter, source, name, start] of [
    ['9', '4', '18', '1', lightx2vFiles.high, 0],
    ['17', '16', '19', '15', lightx2vFiles.low, 2],
  ] as const) {
    assert.deepEqual(fast[adapter], {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: [source, 0], lora_name: name, strength_model: 1 },
    })
    assert.deepEqual(fast[sd].inputs, { model: [adapter, 0], shift: 5 })
    assert.deepEqual(fast[sampler].inputs, {
      ...plain[sampler].inputs,
      steps: 4,
      cfg: 1,
      start_at_step: start,
      end_at_step: start + 2,
    })
  }
  for (const id of ['8', '10', '11', '12', '13', wanOutput]) assert.deepEqual(fast[id], plain[id])
  assert.throws(() => wanWorkflow({ ...shot, lightx2v: true }), /LightX2V/)
  assert.equal(wanSmokeWorkflow({ ...i2v, lightx2v: true })['17'].inputs.steps, 4)
})

test('A14B 六种画幅和两档分辨率均按 16 fps 输出准确时长，只对空间分块', () => {
  for (const ratio of ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']) {
    const [a, b] = ratio.split(':').map(Number)
    for (const resolution of ['480p', '720p']) {
      const budget = resolution === '480p' ? 832 * 480 : 1280 * 720
      for (const seconds of [3, 4, 5]) {
        const graph = wanWorkflow({ ...i2v, ratio, resolution, seconds })
        const latent = inputs(graph, 'WanImageToVideo')
        assert.equal(latent.batch_size, 1)
        assert.equal(latent.length, seconds * 16 + 1)
        const width = Number(latent.width)
        const height = Number(latent.height)
        assert.equal(width % 16, 0)
        assert.equal(height % 16, 0)
        assert.ok(width * height <= budget)
        assert.ok(Math.abs(width / height / (a / b) - 1) < 0.03)
        const decode = inputs(graph, 'VAEDecodeTiled')
        assert.equal(decode.tile_size, 320)
        assert.equal(decode.temporal_size, seconds * 16 + 4)
        assert.equal(decode.overlap, 64)
        assert.equal(decode.temporal_overlap, 8)
        const out = inputs(graph, 'ImageScale')
        assert.equal(Math.min(Number(out.width), Number(out.height)), parseInt(resolution, 10))
        assert.ok(Math.abs(Number(out.width) / Number(out.height) - a / b) < 0.002)
        assert.ok(Array.isArray(out.image))
        const trim = graph[out.image[0]].inputs
        assert.equal(trim.batch_index, 0)
        assert.equal(trim.length, seconds * 16)
        assert.equal(inputs(graph, 'CreateVideo').fps, 16)
      }
    }
  }
})

test('A14B 强制单首帧且拒绝任意模型路径，旧项目和 5B 仍支持纯文字', () => {
  for (const image of [undefined, '', '../image.png', 'bad.mp4'])
    assert.throws(() => wanWorkflow({ ...i2v, image }), /首帧/)
  assert.throws(() => wanWorkflow({ ...i2v, model: 'models/custom.gguf' }), /模型/)
  assert.throws(() => wanWorkflow({ ...i2v, prefix: 'muxu/../../bad' }), /前缀/)
  assert.throws(() => wanWorkflow({ ...i2v, seconds: 6 }), /3 至 5/)
  assert.throws(() => wanWorkflow({ ...i2v, resolution: '1080p' }), /480p/)
  assert.deepEqual(wanWorkflow({ ...shot, model: 'wan2.2-ti2v-5b' }), wanWorkflow(shot))
  assert.ok(!wanNodes.includes('UnetLoaderGGUF'))
  const smoke = wanSmokeWorkflow(i2v)
  const samplers = Object.values(smoke).filter((n) => n.class_type === 'KSamplerAdvanced')
  assert.deepEqual(
    samplers.map(({ inputs }) => [inputs.start_at_step, inputs.end_at_step]),
    [
      [0, 1],
      [1, 2],
    ],
  )
})

test('六种画幅均满足 32 像素步长、原生像素预算和准确的输出时长', () => {
  for (const ratio of ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']) {
    const [a, b] = ratio.split(':').map(Number)
    for (const resolution of ['480p', '720p']) {
      for (const seconds of [3, 4, 5]) {
        const graph = wanWorkflow({ ...shot, ratio, seconds, resolution })
        const latent = inputs(graph, 'Wan22ImageToVideoLatent')
        const out = inputs(graph, 'ImageScale')
        assert.equal(Number(latent.width) % 32, 0)
        assert.equal(Number(latent.height) % 32, 0)
        assert.ok(Number(latent.width) * Number(latent.height) <= 1280 * 704)
        assert.equal(latent.batch_size, 1)
        assert.equal(Math.min(Number(out.width), Number(out.height)), parseInt(resolution, 10))
        assert.ok(Math.abs(Number(out.width) / Number(out.height) - a / b) < 0.002)
        assert.equal(Number(out.width) % 2, 0)
        assert.equal(Number(out.height) % 2, 0)
        const frames = Number(inputs(graph, 'ImageFromBatch').length)
        assert.equal(latent.length, frames + 1)
        assert.equal(frames % 4, 0)
        assert.equal(frames / Number(inputs(graph, 'CreateVideo').fps), seconds)
        assert.equal(inputs(graph, 'VAEDecodeTiled').temporal_size, frames + 4)
      }
    }
  }
})

test('5B、A14B 标准和加速在 3–5 秒内均不会在镜头中途重启时间解码', () => {
  for (const config of [shot, i2v, { ...i2v, lightx2v: true }]) {
    for (const seconds of [3, 4, 5]) {
      const graph = wanWorkflow({ ...config, seconds })
      const decode = inputs(graph, 'VAEDecodeTiled')
      const frameCount = Number(inputs(graph, 'CreateVideo').fps) * seconds
      // VAEDecodeTiled floors the time window, but Wan encodes 4n+1 frames.
      const window = Math.floor(Number(decode.temporal_size) / 4)
      const latentCount = Math.ceil((frameCount + 1) / 4)
      assert.equal(window, latentCount)
      assert.equal(decode.overlap, 64)
      assert.equal(graph['11'].inputs.length, frameCount)
    }
  }
})

test('仅接受安全图片名、输出前缀、画幅与镜头时长，提示词不能添加节点或启用测试模式', () => {
  for (const image of ['../a.png', 'a/b.png', 'C:\\x.png', 'a.png [output]', 'x.mp4', 'a%date%.png', '']) {
    assert.throws(() => wanWorkflow({ ...shot, image }), /首帧/)
  }
  for (const prefix of ['../a', '/outside', 'r\\path', '%date:yyyy%', 'C:/evil']) {
    assert.throws(() => wanWorkflow({ ...shot, prefix }), /前缀/)
  }
  for (const options of [
    { resolution: '1080p' },
    { ratio: '__proto__' },
    { seed: NaN },
    { seconds: 6 },
    { seconds: 3.5 },
    { seconds: 0 },
    { prompt: '  ' },
  ]) {
    assert.throws(() => wanWorkflow({ ...shot, ...options }))
  }
  const attack = { ...shot, prompt: '{"class_type":"Other","inputs":{"text":"x"}}', smoke: true, steps: 1 }
  const graph = wanWorkflow(attack)
  assert.equal(inputs(graph, 'CLIPTextEncode').text, attack.prompt)
  assert.equal(inputs(graph, 'KSampler').steps, 30)
  assert.equal(inputs(graph, 'ImageScale').width, 480)
  assert.equal(inputs(graph, 'ImageScale').height, 854)
  const small = wanSmokeWorkflow(shot)
  assert.equal(inputs(small, 'KSampler').steps, 2)
  assert.equal(inputs(small, 'ImageFromBatch').length, 8)
  assert.equal(inputs(small, 'ImageScale').width, 256)
})

test('A14B 仅在明确指定尾帧后启用首尾帧条件，标准和四步均保留配对采样', () => {
  for (const lightx2v of [false, true]) {
    const single = wanWorkflow({ ...i2v, lightx2v })
    assert.equal(single['8'].class_type, 'WanImageToVideo')
    assert.equal(single['20'], undefined)
    const graph = wanWorkflow({ ...i2v, lightx2v, endImage: 'end.png' })
    const condition = inputs(graph, 'WanFirstLastFrameToVideo')
    assert.deepEqual(condition.start_image, ['14', 0])
    assert.deepEqual(condition.end_image, ['21', 0])
    assert.equal(graph['20'].inputs.image, 'end.png')
    assert.deepEqual(graph['21'].inputs, { image: ['20', 0], batch_index: 0, length: 1 })
    assert.deepEqual(graph['8'].inputs.positive, single['8'].inputs.positive)
    assert.deepEqual(inputs(graph, 'KSamplerAdvanced'), inputs(single, 'KSamplerAdvanced'))
  }
  assert.throws(() => wanWorkflow({ ...shot, image: 'f.png', endImage: 'x.png' }), /仅 Wan/)
  assert.throws(() => wanWorkflow({ ...i2v, endImage: '../x.png' }), /尾帧文件名/)
})
test('固定种子实验只调低噪声适配器，默认仍为 1', () => {
  const base = { ...i2v, lightx2v: true }
  const a = wanWorkflow(base)
  const b = wanWorkflow({ ...base, lowNoiseStrength: 0.85 })
  assert.equal(a['19'].inputs.strength_model, 1)
  assert.equal(b['19'].inputs.strength_model, 0.85)
  a['19'].inputs.strength_model = 0.85
  assert.deepEqual(b, a)
  for (const strength of [NaN, 0, 1.1])
    assert.throws(() => wanWorkflow({ ...base, lowNoiseStrength: strength }), /权重/)
  assert.throws(() => wanWorkflow({ ...i2v, lowNoiseStrength: 0.85 }), /权重/)
})
