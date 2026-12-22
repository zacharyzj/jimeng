import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  imageFiles,
  imageNodes,
  imageOutput,
  imageSmokeWorkflow,
  imageWorkflow,
} from './comfy-image-workflow.ts'

const z = 'z-image-turbo'
const klein = 'flux-2-klein-4b'
const brief = { prompt: '清晨的小河，白鹭飞过', seed: 103, ratio: '9:16', prefix: 'muxu/6f57-ab94' }
type Graph = ReturnType<typeof imageWorkflow>
function inputs(graph: Graph, kind: string) {
  const node = Object.values(graph).find((n) => n.class_type === kind)
  assert.ok(node, kind)
  return node.inputs
}

test('两个文生图工作流保持六种画幅、单批次、原生 16 像素步长及指定输出前缀', () => {
  for (const model of [z, klein] as const) {
    for (const ratio of ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']) {
      const graph = imageWorkflow({ ...brief, model, ratio })
      const [a, b] = ratio.split(':').map(Number)
      const latent = inputs(graph, model === z ? 'EmptySD3LatentImage' : 'EmptyFlux2LatentImage')
      const width = Number(latent.width)
      const height = Number(latent.height)
      assert.equal(width * b, height * a)
      assert.ok(width * height >= 900000 && width * height <= 1024 ** 2)
      assert.equal(width % 16, 0)
      assert.equal(height % 16, 0)
      assert.equal(latent.batch_size, 1)
      assert.equal(inputs(graph, 'UNETLoader').unet_name, imageFiles[model].unet)
      assert.equal(inputs(graph, 'CLIPLoader').clip_name, imageFiles[model].clip)
      assert.equal(inputs(graph, 'CLIPLoader').type, model === z ? 'lumina2' : 'flux2')
      assert.equal(inputs(graph, 'VAELoader').vae_name, imageFiles[model].vae)
      assert.equal(inputs(graph, 'CLIPTextEncode').text, brief.prompt)
      assert.equal(graph[imageOutput].class_type, 'SaveImage')
      assert.equal(graph[imageOutput].inputs.filename_prefix, brief.prefix)
      assert.ok(!Object.values(graph).some((n) => n.class_type === 'LoadImage'))
      if (model === klein) {
        assert.deepEqual(inputs(graph, 'Flux2Scheduler'), { width, height, steps: 4 })
        assert.equal(inputs(graph, 'RandomNoise').noise_seed, brief.seed)
        assert.equal(inputs(graph, 'CFGGuider').cfg, 1)
        assert.equal(inputs(graph, 'KSamplerSelect').sampler_name, 'euler')
      } else {
        const sampler = inputs(graph, 'KSampler')
        assert.equal(inputs(graph, 'ModelSamplingAuraFlow').shift, 3)
        assert.equal(sampler.steps, 8)
        assert.equal(sampler.sampler_name, 'res_multistep')
        assert.equal(sampler.scheduler, 'simple')
        assert.equal(sampler.cfg, 1)
        assert.equal(sampler.seed, brief.seed)
      }
    }
  }
})

test('Klein 将单图或双图按顺序接到正负两条条件分支，独立控制画幅并限制参考图像素', () => {
  for (const images of [['role.png'], ['role.jpeg', 'style.webp']]) {
    const graph = imageWorkflow({ ...brief, model: klein, images })
    function source(link: unknown, kind: string) {
      assert.ok(Array.isArray(link))
      assert.equal(link[1], 0)
      const node = graph[link[0]]
      assert.equal(node.class_type, kind)
      return node.inputs
    }
    for (const branch of ['positive', 'negative']) {
      let link = inputs(graph, 'CFGGuider')[branch]
      for (const image of images.toReversed()) {
        const ref = source(link, 'ReferenceLatent')
        const encoded = source(ref.latent, 'VAEEncode')
        const scaled = source(encoded.pixels, 'ImageScaleToTotalPixels')
        assert.equal(scaled.resolution_steps, 16)
        assert.equal(Number(scaled.megapixels) * images.length, 1)
        const first = source(scaled.image, 'ImageFromBatch')
        assert.equal(first.batch_index, 0)
        assert.equal(first.length, 1)
        assert.equal(source(first.image, 'LoadImage').image, image)
        link = ref.conditioning
      }
      source(link, branch === 'positive' ? 'CLIPTextEncode' : 'ConditioningZeroOut')
    }
    assert.equal(inputs(graph, 'EmptyFlux2LatentImage').width, 720)
  }
})

test('节点探测包含完整工作流，所有连线都能溯源到本次图', () => {
  for (const model of [z, klein] as const) {
    const graph = imageWorkflow({ ...brief, model, images: model === z ? [] : ['one.png', 'two.png'] })
    const seen = new Set<string>()
    function visit(id: string) {
      if (seen.has(id)) return
      assert.ok(graph[id])
      seen.add(id)
      for (const input of Object.values(graph[id].inputs)) if (Array.isArray(input)) visit(input[0])
    }
    visit(imageOutput)
    assert.equal(seen.size, Object.keys(graph).length)
    assert.deepEqual(new Set(imageNodes[model]), new Set(Object.values(graph).map((n) => n.class_type)))
  }
})

test('拒绝任意路径、未支持的模型或参考图数量，外部参数无法切换诊断模式', () => {
  const input = { ...brief, model: klein } as const
  for (const name of [
    '../file.png',
    'C:\\ref.png',
    'file.png [output]',
    'x%name%.png',
    'http://x.jpg',
    'x.mp4',
    '',
  ]) {
    assert.throws(() => imageWorkflow({ ...input, images: [name] }), /参考图/)
  }
  for (const prefix of ['../a', 'muxu/../escape', 'muxu/%date%', 'other/file', 'C:/out'])
    assert.throws(() => imageWorkflow({ ...input, prefix }), /前缀/)
  assert.throws(() => imageWorkflow({ ...input, model: z, images: ['ref.png'] }), /文生图/)
  assert.throws(() => imageWorkflow({ ...input, images: ['a.png', 'b.png', 'c.png'] }), /两张/)
  assert.throws(() => imageWorkflow({ ...input, ratio: '__proto__' }), /比例/)
  assert.throws(() => imageWorkflow({ ...input, model: 'constructor' as typeof klein }), /模型/)
  assert.throws(() => imageWorkflow({ ...input, prompt: '  ' }), /提示词/)
  assert.throws(() => imageWorkflow({ ...input, seed: NaN }), /随机种子/)
  const external = { ...input, smoke: true, steps: 1, width: 1 }
  assert.equal(inputs(imageWorkflow(external), 'Flux2Scheduler').steps, 4)
  assert.equal(inputs(imageSmokeWorkflow(input), 'Flux2Scheduler').width, 256)
  assert.equal(inputs(imageSmokeWorkflow({ ...brief, model: z }), 'KSampler').steps, 2)
})
