import assert from 'node:assert/strict'
import test from 'node:test'
import { canReuseImage, inImageScope, planImages, sameLook } from '../src/imagePlan.ts'
import type { Asset } from '../src/types.ts'

const all = { kind: 'all' } as const
const second = { kind: 'episode', episode: 2 } as const
const actor = { kind: 'character', name: '林晚' } as const
const look = (id: string, variant: string, patch: Partial<Asset> = {}): Asset => ({
  id,
  kind: 'character',
  name: '林晚',
  variant,
  episodes: [2],
  description: '灰色 衣领',
  ...patch,
})

test('范围筛选与任务执行核验采用相同规则，已过期原图与已有图片的目标不参与复用', () => {
  const source = look('a', ' 夜装 ', { name: ' 林晚 ', image: '定稿', episodes: [1] })
  const target = look('b', '夜装', { description: '灰色\n衣领' })
  assert.ok(inImageScope(source, actor))
  assert.ok(!inImageScope(source, second))
  assert.ok(inImageScope(target, second))
  assert.ok(inImageScope({ ...source, episodes: [] }, second))
  assert.ok(sameLook(source, target))
  assert.ok(!sameLook(source, { ...target, kind: 'scene' }))
  assert.ok(!sameLook(source, { ...target, name: '林 晚' }))
  assert.ok(!sameLook(source, { ...target, description: '不同款式' }))
  assert.ok(canReuseImage(source, target))
  assert.ok(!canReuseImage({ ...source, imageOutdated: true }, target))
  assert.ok(!canReuseImage(source, { ...target, image: '已有' }))
})

test('全量稳定保留原顺序，角色优先，同造型同描述合并，场景道具各自保留', () => {
  const assets = [
    look('scene', '', { kind: 'scene' }),
    look('a', '西装', { episodes: [1] }),
    look('prop', '西装', { kind: 'prop' }),
    look('b', '西装', { name: '陈屿' }),
    look('c', ' 西装 ', { name: ' 林晚 ', description: ' 灰色\n   衣领 ' }),
    look('d', '西装', { description: '黑色衣领' }),
    look('scene2', '', { kind: 'scene' }),
  ]
  const original = structuredClone(assets)
  const expected = [
    { ids: ['a', 'c'] },
    { ids: ['b'] },
    { ids: ['d'] },
    { ids: ['scene'] },
    { ids: ['prop'] },
    { ids: ['scene2'] },
  ]
  assert.deepEqual(planImages(assets, all, 'single'), expected)
  assert.deepEqual(planImages(assets, all, 'pair'), expected)
  assert.deepEqual(planImages(assets, actor, 'single'), [expected[0], expected[2]])
  assert.deepEqual(assets, original)
})

test('按集包含全剧资产，只给所选的缺图项复用完全匹配的新图，可以跨集查找', () => {
  const assets = [
    look('otherEpisode', '红衣', { episodes: [1] }),
    look('global', '红衣', { episodes: [] }),
    look('episode', '红衣'),
    look('excluded', '红衣'),
    look('old', '红衣', { image: '旧版', imageOutdated: true }),
    look('other', '红衣', { image: '另一人', name: '陈屿' }),
    look('source', '红衣', { image: '定稿', episodes: [3] }),
    look('source2', '红衣', { image: '另一版', episodes: [4] }),
    look('new', '红衣', { description: '黑色衣领' }),
    look('otherVariant', '蓝衣'),
    look('prop', '', { kind: 'prop', episodes: [] }),
    look('scene', '', { kind: 'scene', episodes: [3] }),
  ]
  const excluded = new Set(['excluded', 'prop'])
  assert.deepEqual(planImages(assets, second, 'pair', excluded), [
    { ids: ['global', 'episode'], reuse: 'source' },
    { ids: ['new'], second: ['otherVariant'] },
  ])
  assert.deepEqual(planImages(assets, { kind: 'episode', episode: 0 }, 'single'), [])
  assert.deepEqual(planImages(assets.slice(0, 6), second, 'single', excluded), [
    { ids: ['global', 'episode'] },
  ])
  assert.deepEqual(
    planImages(
      assets.filter((a) => a.image),
      all,
      'single',
    ),
    [],
  )
})

test('两造型一次出图只配同一角色的不同非空造型，奇数余项与未命名造型单独生成', () => {
  const assets = [
    look('a', '红衣'),
    look('b', '雨衣', { name: '陈屿' }),
    look('c', '蓝衣'),
    look('d', '红衣'),
    look('e', '蓝衣'),
    look('f', '风衣'),
    look('g', '  '),
    look('h', '夹克', { name: '陈屿' }),
  ]
  assert.deepEqual(planImages(assets, all, 'pair'), [
    { ids: ['a', 'd'], second: ['c', 'e'] },
    { ids: ['b'], second: ['h'] },
    { ids: ['f'] },
    { ids: ['g'] },
  ])
  assert.deepEqual(planImages(assets, actor, 'pair', new Set(['a', 'c', 'e'])), [
    { ids: ['d'], second: ['f'] },
    { ids: ['g'] },
  ])
})

test('重复造型的不同描述分开，搭配其他造型时不浪费可用的双图任务', () => {
  const assets = [
    look('a', '甲'),
    look('b', '乙'),
    look('c', '丙'),
    look('d', '丙', { description: '另一版' }),
  ]
  assert.deepEqual(planImages(assets, all, 'pair'), [
    { ids: ['a'], second: ['c'] },
    { ids: ['b'], second: ['d'] },
  ])
})

test('试样只取范围内未配图角色的第一个可用造型，其他集有图不影响本集', () => {
  const assets = [
    look('a', '红衣'),
    look('b', '蓝衣'),
    look('c', '红衣'),
    look('d', '礼服', { name: '陈屿' }),
    look('e', '大衣', { name: '江川' }),
    look('f', '礼服', { name: '陈屿', episodes: [], image: '全剧参考' }),
    look('g', '蓝衣', { episodes: [3], image: '定稿' }),
    look('h', '', { kind: 'scene' }),
    look('i', '', { kind: 'prop' }),
  ]
  assert.deepEqual(planImages(assets, all, 'sample'), [{ ids: ['e'] }])
  assert.deepEqual(planImages(assets, actor, 'sample'), [])
  assert.deepEqual(planImages(assets, second, 'sample'), [{ ids: ['a', 'c'] }, { ids: ['e'] }])
  assert.deepEqual(planImages(assets, second, 'sample', new Set(['a', 'c'])), [
    { ids: ['b'], reuse: 'g' },
    { ids: ['e'] },
  ])
})

test('旧项目无造型、未填集数或缺少过期标记时，按全剧未命名造型处理', () => {
  const legacy = { id: 'old', kind: 'character', name: '林晚', description: '灰色 衣领' } as Asset
  const assets = [legacy, look('a', ''), look('b', '甲'), look('c', '乙')]
  assert.deepEqual(planImages(assets, second, 'pair'), [{ ids: ['old', 'a'] }, { ids: ['b'], second: ['c'] }])
  assert.deepEqual(planImages([{ ...legacy, image: '现图' }, look('a', '')], second, 'single'), [
    { ids: ['a'], reuse: 'old' },
  ])
})
