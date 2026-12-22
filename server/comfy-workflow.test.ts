import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { wanFiles, wanNodes, wanOutput, wanSmokeWorkflow, wanWorkflow } from './comfy-workflow.ts'

const shot = { prompt: '沿着清晨的河面前进', ratio: '9:16', seconds: 5, seed: 123 }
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
        assert.equal(inputs(graph, 'VAEDecodeTiled').temporal_size, 32)
      }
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
