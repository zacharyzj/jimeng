import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createCanvas, Image, loadImage } from '@napi-rs/canvas'
import { canPairOutfits, outfitSheet, splitOutfitSheet } from '../src/outfitSheet.ts'
import { emptyEpisode, makeProject, portraits, presets } from '../src/project.ts'
import { imagePrompt } from '../src/skills.ts'
import type { Asset } from '../src/types.ts'

const first: Asset = {
  kind: 'character',
  name: '林冬',
  id: 'private-id-a',
  variant: '校服',
  description: '短发，藏蓝色制服',
  episodes: [1],
  image: 'private-image',
}
const second: Asset = {
  ...first,
  id: 'private-id-b',
  variant: '运动服',
  description: '短发，橙色夹克',
}

function project(portrait: string) {
  const p = makeProject({
    title: '重逢',
    prompt: '',
    audience: '都市青年',
    style: presets[0],
    references: [],
    ratio: '9:16',
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [emptyEpisode()],
  })
  return { ...p, portrait, memory: '左眼下有泪痣', assets: [first, second] }
}

test('立绘合图左右等宽，普通和无头三视图上下等高，各格复用单张构图和对应造型', () => {
  for (const [index, portrait] of portraits.entries()) {
    const p = project(portrait)
    const { ratio, axis, prompt } = outfitSheet(p, first, second)
    assert.equal(ratio, index ? '1:1' : '4:3')
    assert.equal(axis, index ? 'y' : 'x')
    assert.ok(prompt.includes(index ? '上下等高两格' : '左右等宽两格'))
    assert.ok(prompt.includes(imagePrompt(p, first).split('\n')[0]))
    const context = JSON.parse(prompt.split('\n').at(-1)!)
    assert.equal(context.画幅, ratio)
    assert.equal(context.角色, first.name)
    assert.equal(context.美术要求, p.style.prompt)
    assert.equal(context.项目记忆, p.memory)
    assert.deepEqual(context[index ? '上格' : '左格'], { 造型: first.variant, 外观与服饰: first.description })
    assert.deepEqual(context[index ? '下格' : '右格'], {
      造型: second.variant,
      外观与服饰: second.description,
    })
    assert.doesNotMatch(prompt, /private-|9:16|\.jpg/)
    p.memoryEnabled = false
    assert.ok(!outfitSheet(p, first, second).prompt.includes(p.memory))
  }
})

test('只允许两个同名角色的不同造型，拒绝跨角色、同一资产、重复或空白造型', () => {
  assert.ok(canPairOutfits(first, second))
  const p = project(portraits[0])
  for (const change of [
    { kind: 'prop' },
    { kind: 'scene' },
    { name: '林夏' },
    { id: first.id },
    { variant: '  校服 ' },
    { variant: ' ' },
  ] satisfies Partial<Asset>[]) {
    const other = { ...second, ...change }
    assert.ok(!canPairOutfits(first, other))
    assert.throws(() => outfitSheet(p, other, first), /同一角色/)
  }
})

// Supply the two WebView DOM entry points, keeping actual PNG codecs and pixel operations.
function canvasFixture(t: TestContext) {
  const document = { createElement: () => createCanvas(1, 1) }
  for (const [name, value] of Object.entries({ document, Image })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
}

test('拆图保留原始像素、顺序和透明度，奇数尺寸仅舍弃中缝', async (t) => {
  canvasFixture(t)
  for (const axis of ['x', 'y'] as const) {
    const x = axis === 'x'
    const width = x ? 401 : 400
    const height = x ? 300 : 401
    const w = x ? 200 : width
    const h = x ? height : 200
    const sheet = createCanvas(width, height)
    const source = sheet.getContext('2d')
    source.fillStyle = 'red'
    source.fillRect(0, 0, w, h)
    source.fillStyle = 'lime'
    source.fillRect(x ? w : 0, x ? 0 : h, x ? 1 : width, x ? height : 1)
    source.fillStyle = 'blue'
    source.fillRect(width - 2, height - 2, 2, 2)
    const pair = await splitOutfitSheet(sheet.toDataURL('image/png'), axis)
    assert.equal(pair.length, 2)
    for (const [i, data] of pair.entries()) {
      assert.match(data, /^data:image\/png;base64,/)
      const image = await loadImage(data)
      assert.deepEqual([image.width, image.height], [w, h])
      const actual = createCanvas(w, h).getContext('2d')
      actual.drawImage(image, 0, 0)
      const expected = source.getImageData(i * (width - w), i * (height - h), w, h)
      assert.deepEqual(actual.getImageData(0, 0, w, h).data, expected.data)
    }
  }
})

test('拒绝远程地址、损坏数据、过小和方向明显不符的合图，明确提示逐张生成', async (t) => {
  canvasFixture(t)
  const png = (w: number, h: number) => createCanvas(w, h).toDataURL('image/png')
  for (const bad of [
    'https://example.invalid/image.png',
    'data:image/png;base64,YWJj',
    png(32, 24),
    png(300, 400),
    png(400, 400),
  ])
    await assert.rejects(splitOutfitSheet(bad, 'x'), /逐张生成/)
  await assert.rejects(splitOutfitSheet(png(400, 300), 'y'), /逐张生成/)
})
