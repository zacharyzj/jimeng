import assert from 'node:assert/strict'
import test from 'node:test'
import { perform, steps } from '../src/generate.ts'
import { makeProject, presets } from '../src/project.ts'
import { defaultVideoPrompt, videoPrompt, wanPrompt } from '../src/skills.ts'
import type { Shot } from '../src/types.ts'

function project(provider: 'comfyui' | 'gemini' = 'comfyui') {
  const shot: Shot = {
    id: 'target',
    scene: '雨巷',
    characters: ['林晚'],
    description: '红衣少女走来',
    camera: '仰拍远景',
    videoPrompt: '蓝衣少女回首，缓慢推近。',
    dialogue: '别走！',
    seconds: 4,
    video: new Blob(['旧片']),
    synced: new Blob(['旧口型']),
    mouth: { x: 0.4, y: 0.6, width: 0.06 },
    processed: {
      video: new Blob(['旧后期']),
      seconds: 4,
      width: 960,
      height: 1708,
      fps: 32,
      deflicker: true,
      upscale: true,
      interpolate: true,
    },
    dubbing: { voice: 'Vivian', text: '别走！', narration: false, audio: new Blob(['原声']) },
    videoOutdated: true,
  }
  const p = makeProject({
    title: '雨夜',
    audience: '',
    prompt: '',
    ratio: '9:16',
    style: presets[0],
    references: [],
    agents: { analyst: 'demo', writer: 'demo', director: 'demo' },
    episodes: [{ title: '', outline: '', body: '雨夜相逢', shots: [{ ...shot, id: 'other' }, shot] }],
  })
  p.mediaAgents = { image: { provider: 'comfyui' }, video: { provider } }
  p.memory = '只用自然光'
  p.assets = ['红衣', '蓝衣'].map((variant, i) => ({
    id: 'a' + i,
    kind: 'character',
    name: '林晚',
    variant,
    description: variant + '绸缎质感',
    episodes: [1],
    image: 'data:image/png;base64,' + btoa(String(i)),
    imageOutdated: true,
  }))
  return p
}

test('默认视频提示词取自分镜，清空自定义词后两个服务都恢复原画面和运镜', () => {
  const p = project()
  const shot = p.episodes[0].shots[1]
  shot.videoPrompt = '  '
  assert.equal(defaultVideoPrompt(shot), '红衣少女走来。仰拍远景')
  assert.equal(
    wanPrompt(p, shot, '加雨', []),
    '红衣少女走来。仰拍远景。雨巷。加雨。' + p.style.prompt + '。只用自然光',
  )
  const prompt = videoPrompt(p, shot)
  assert.ok(prompt.includes(shot.description) && prompt.includes(shot.camera))
  shot.videoPrompt = '推近'.repeat(500)
  assert.ok(wanPrompt(p, shot, '最后停住', []).includes('最后停住'))
})

for (const provider of ['comfyui', 'gemini'] as const) {
  test(provider + ' 返工只使用新画面、运镜和匹配造型，成功后仅替换指定视频并清理旧口型', async (t) => {
    const p = project(provider)
    const [other, shot] = p.episodes[0].shots
    p.assets[1].imageOutdated = false
    const frame = 'data:image/png;base64,' + btoa('frame')
    const fetchData = globalThis.fetch
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      if (url.startsWith('data:')) return fetchData(url)
      const data = JSON.parse(String(options.body))
      assert.equal(data.provider, provider)
      for (const text of [shot.videoPrompt!, '林晚', '雨巷', '别走！', '加雨', p.style.prompt, p.memory])
        assert.ok(data.prompt.includes(text), text)
      assert.doesNotMatch(data.prompt, /红衣|仰拍远景/)
      if (url === '/api/image') {
        assert.equal(provider, 'comfyui')
        assert.equal(data.refs[0].data, p.assets[1].image)
        return Response.json({ value: frame })
      }
      assert.equal(url, '/api/video')
      assert.equal(data.seconds, 4)
      assert.equal(data.refs[0].data, provider === 'comfyui' ? frame : p.assets[1].image)
      return Response.json({ value: 'data:video/mp4;base64,' + btoa('new') })
    })
    assert.deepEqual(steps(p, 'video', 0), [])
    const [step] = steps(p, 'video', 0, shot.id)
    const result = await perform(p, step, '加雨', new AbortController().signal)
    const [unchanged, replacement] = result.episodes[0].shots
    assert.equal(unchanged, other)
    assert.equal(await replacement.video!.text(), 'new')
    assert.equal(replacement.videoSource, provider)
    assert.equal(replacement.videoOutdated, undefined)
    assert.equal(replacement.synced, undefined)
    assert.equal(replacement.mouth, undefined)
    assert.equal(replacement.processed, undefined)
    assert.equal(replacement.dubbing, shot.dubbing)
    assert.equal(replacement.videoPrompt, shot.videoPrompt)
    assert.equal(await shot.video!.text(), '旧片')
    assert.ok(shot.videoOutdated)
  })
}

test('资产重绘成功后只清除当前图片的过期标记', async (t) => {
  const p = project()
  const [step] = steps(p, 'image', 0, 'a1')
  const image = 'data:image/png;base64,bmV3'
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, '/api/image')
    assert.match(JSON.parse(String(options.body)).prompt, /蓝衣绸缎质感/)
    return Response.json({ value: image })
  })
  const result = await perform(p, step, '', new AbortController().signal)
  assert.equal(result.assets[0], p.assets[0])
  assert.equal(result.assets[1].image, image)
  assert.equal(result.assets[1].imageOutdated, undefined)
  assert.ok(p.assets[1].imageOutdated)
})

test('服务失败、结果为空或提交后中止，不修改现有图片、视频、口型和过期标记', async (t) => {
  const p = project()
  p.episodes[0].shots[1].firstFrame = 'data:image/png;base64,' + btoa('manual')
  const before = structuredClone(p)
  const controller = new AbortController()
  const [image] = steps(p, 'image', 0, 'a1')
  const [video] = steps(p, 'video', 0, 'target')
  const { mock } = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: '服务失败' }))
  await assert.rejects(perform(p, video, '', controller.signal), /服务失败/)
  mock.mockImplementation(async () => Response.json({ value: '' }))
  await assert.rejects(perform(p, image, '', controller.signal), /图片文件/)
  await assert.rejects(perform(p, video, '', controller.signal), /视频文件/)
  mock.mockImplementation(async () => {
    controller.abort()
    return Response.json({ value: 'data:image/png;base64,bmV3' })
  })
  await assert.rejects(perform(p, image, '', controller.signal), { name: 'AbortError' })
  assert.deepEqual(p, before)
})
