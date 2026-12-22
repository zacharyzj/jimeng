import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { imageSteps, perform, steps } from '../src/generate.ts'
import { planImages } from '../src/imagePlan.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import type { Asset, ComfyImageModel, Reference } from '../src/types.ts'

const image = (tag: string) => 'data:image/png;base64,' + btoa(tag)
const signal = new AbortController().signal
const look = (id: string, variant: string, patch: Partial<Asset> = {}): Asset => ({
  id,
  kind: 'character',
  name: '林晚',
  variant,
  description: '灰色 衣领',
  episodes: [1],
  ...patch,
})

function project(assets: Asset[], model: ComfyImageModel = 'flux-2-klein-4b') {
  const p = makeProject({
    title: '雨夜',
    prompt: '',
    audience: '',
    ratio: '9:16',
    style: { ...presets[0], image: image('style') },
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [emptyEpisode(), emptyEpisode()],
  })
  p.assets = assets
  p.mediaAgents = { image: { provider: 'comfyui', model }, video: { provider: 'demo' } }
  return p
}

function mockImages(t: TestContext) {
  const requests: { model: string; prompt: string; refs: Reference[] }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/image')
    requests.push(JSON.parse(String(init.body)))
    return Response.json({ value: image('result' + requests.length) })
  })
  return requests
}

test('一张图回填多集重复造型，换装沿用刚完成的同名角色图，跳过过期图和其他资产', async (t) => {
  const calls = mockImages(t)
  const p = project([
    look('old', '雨衣', { image: image('stale'), imageOutdated: true }),
    look('other', '雨衣', { name: '陈屿', image: image('other') }),
    look('scene', '雨衣', { kind: 'scene', image: image('scene') }),
    look('a', '雨衣'),
    look('b', '雨衣', { episodes: [2], description: '灰色\n衣领' }),
    look('c', '便装', { episodes: [2] }),
  ])
  const batch = imageSteps(p, 1, planImages(p.assets, { kind: 'all' }, 'single'))
  assert.deepEqual(batch, steps(p, 'image', 1))
  assert.deepEqual(
    batch.map((s) => s.id),
    ['a', 'c'],
  )
  assert.equal(batch[0].index, 1)
  const first = await perform(p, batch[0], '逆光', signal)
  assert.equal(calls.length, 1)
  assert.match(calls[0].prompt, /逆光/)
  assert.deepEqual(
    calls[0].refs.map((r) => r.data),
    [p.style.image],
  )
  assert.deepEqual(
    first.assets.slice(3).map((a) => a.image),
    [image('result1'), image('result1'), undefined],
  )
  assert.equal(first.assets[0], p.assets[0])
  const final = await perform(first, batch[1], '', signal)
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls[1].refs.map((r) => r.data),
    [p.style.image, image('result1')],
  )
  assert.match(calls[1].prompt, /便装/)
  assert.equal(final.assets[5].image, image('result2'))
  assert.deepEqual(steps(final, 'image', 1), [])
  assert.ok(p.assets.slice(3).every((a) => !a.image))
})

test('跨集精确复用只填选中的缺图项，来源过期或目标改变时停止，全程无需请求', async (t) => {
  const calls = mockImages(t)
  const p = project([
    look('ref', '雨衣', { image: image('existing') }),
    look('other', '雨衣'),
    look('all', '雨衣', { episodes: [] }),
    look('target', '雨衣', { episodes: [2] }),
    look('excluded', '雨衣', { episodes: [2] }),
  ])
  const plan = planImages(p.assets, { kind: 'episode', episode: 2 }, 'single', new Set(['excluded']))
  const [step] = imageSteps(p, 1, plan)
  const result = await perform(p, step, '', signal)
  assert.deepEqual(
    result.assets.map((a) => a.image),
    [image('existing'), undefined, image('existing'), image('existing'), undefined],
  )
  for (const [id, change] of [
    ['ref', { imageOutdated: true }],
    ['target', { description: '新衣领' }],
    ['all', { image: image('manual') }],
  ] as const) {
    const assets = p.assets.map((a) => (a.id === id ? { ...a, ...change } : a))
    await assert.rejects(perform({ ...p, assets }, step, '', signal), /资产清单已变动/)
  }
  assert.equal(calls.length, 0)
})

test('Z-Image Turbo 换装只发文本，不读取风格图或已有角色图', async (t) => {
  const calls = mockImages(t)
  const p = project([look('a', '雨衣', { image: image('existing') }), look('b', '便装')], 'z-image-turbo')
  p.style.image = '/styles/0.jpg'
  const [step] = imageSteps(p, 0, planImages(p.assets, { kind: 'character', name: '林晚' }, 'single'))
  await perform(p, step, '', signal)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'z-image-turbo')
  assert.deepEqual(calls[0].refs, [])
  assert.doesNotMatch(calls[0].prompt, /图1|图2|data:image/)
})

test('合图分两组回填，第二格拆图失败或中途取消时不写入任一格', async (t) => {
  const calls = mockImages(t)
  const p = project([look('a', '雨衣'), look('b', '便装'), look('c', '雨衣'), look('d', '便装')])
  const before = structuredClone(p)
  const [step] = imageSteps(p, 0, planImages(p.assets, { kind: 'all' }, 'pair'))
  const controller = new AbortController()
  let scenario = 'fail'
  // Split geometry and codecs are covered separately. Here we inject a fault after the first crop.
  class Image {
    naturalWidth = 512
    naturalHeight = 512
    async decode() {}
  }
  const document = {
    createElement() {
      let crop = 0
      return {
        getContext: () => ({ clearRect() {}, drawImage() {} }),
        toDataURL() {
          if (++crop === 2) {
            if (scenario === 'fail') throw Error('第二格失败')
            if (scenario === 'stop') controller.abort()
          }
          return image('crop' + crop)
        },
      }
    },
  }
  for (const [key, value] of Object.entries({ Image, document })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  await assert.rejects(perform(p, step, '', signal), /合图拆分失败/)
  assert.deepEqual(p, before)
  scenario = 'stop'
  await assert.rejects(perform(p, step, '', controller.signal), { name: 'AbortError' })
  assert.deepEqual(p, before)
  scenario = 'ok'
  const done = await perform(p, step, '', signal)
  assert.equal(calls.length, 3)
  assert.deepEqual(
    done.assets.map((a) => a.image),
    [image('crop1'), image('crop2'), image('crop1'), image('crop2')],
  )
  assert.deepEqual(p, before)
})
