import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject, presets } from '../src/project.ts'
import { isGroup, videoContext } from '../src/shotDesign.ts'
import type { Asset, Shot } from '../src/types.ts'

function fixture() {
  const shot: Shot = {
    id: 'shot',
    scene: '城门',
    camera: '全景',
    description: '六名鼓手列队，两侧侍女分列。',
    characters: ['鼓手', '侍女', '阿秋', '青禾'],
    dialogue: '',
    seconds: 4,
  }
  const p = makeProject({
    title: '',
    prompt: '',
    audience: '',
    style: presets[1],
    ratio: '9:16',
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [{ title: '', body: '', outline: '', shots: [shot] }],
  })
  function asset(
    name: string,
    variant: string,
    description: string,
    kind: Asset['kind'] = 'character',
  ): Asset {
    return { id: name + variant, name, variant, description, kind, episodes: [1] }
  }
  p.assets = [
    asset('城门', '清晨', '石阶', 'scene'),
    asset('阿秋', '童年布衣', '儿时造型'),
    asset('阿秋', '青衫', '手持童年旧物，走在人群中'),
    asset('青禾', '短袄', '乌发'),
    asset('侍女', '春装', '侍女群像'),
    asset('鼓手', '红衣', '鼓手群演'),
  ]
  const context = (patch: Partial<Shot> = {}, note = '') => videoContext(p, { ...shot, ...patch }, 0, note)
  return { p, shot, context }
}

test('群像按镜头出场顺序保留两组群演及场景，不混入同集主角', () => {
  const { p, shot, context } = fixture()
  const before = structuredClone(shot)
  const visible = context()
  assert.deepEqual(visible.shot.characters, ['鼓手', '侍女'])
  assert.deepEqual(
    visible.designs.map((a) => a.name),
    ['鼓手', '侍女', '城门'],
  )
  assert.equal(isGroup(p.assets[2]), false)
  assert.deepEqual(shot, before)
})

test('群像保留描述、运镜、对白、返工点名的角色和指定造型，排除画外音', () => {
  const { context } = fixture()
  for (const [patch, note] of [
    [{ description: '人群中，阿秋抬头。' }, ''],
    [{ camera: '推进至阿秋脸部' }, ''],
    [{ dialogue: '青禾（画外音）：看！\n阿秋（轻声）：来了。' }, ''],
    [{}, '阿秋转身'],
    [{}, '着青衫者转身'],
  ] as const) {
    const visible = context(patch, note)
    assert.deepEqual(visible.shot.characters, ['鼓手', '侍女', '阿秋'])
    assert.equal(visible.designs[2].variant, '青衫')
  }
})

test('空镜清理人物但保留场景，普通双人镜头与无造型者不被过滤', () => {
  const { context } = fixture()
  const empty = context({ camera: '空镜头，固定', dialogue: '阿秋：到了。' })
  assert.deepEqual(empty.shot.characters, [])
  assert.deepEqual(
    empty.designs.map((a) => a.name),
    ['城门'],
  )
  assert.deepEqual(context({ description: '阿秋走近' }, '改为空镜').shot.characters, [])
  const pair = ['阿秋', '客人']
  assert.deepEqual(context({ characters: pair, videoPrompt: '两人对坐' }).shot.characters, pair)
  assert.deepEqual(context({ characters: [], description: '雨落石阶' }).shot.characters, [])
})

test('同集切换回忆与当下造型，返工可以指定造型或覆盖旧画面', () => {
  const { context } = fixture()
  const look = (patch: Partial<Shot>, note = '') =>
    context({ characters: ['阿秋'], description: '阿秋望向远方', ...patch }, note).designs[0].variant
  assert.equal(look({ dialogue: '阿秋：我还记得童年。' }), '青衫')
  assert.equal(look({ camera: '闪回，中景' }), '童年布衣')
  assert.equal(look({ description: '回忆里，阿秋过桥。' }), '童年布衣')
  assert.equal(look({ description: '回忆里，阿秋过桥。' }, '切回现实'), '青衫')
  assert.equal(look({ description: '回忆里，阿秋过桥。', videoPrompt: '阿秋拂袖' }), '青衫')
  assert.equal(look({}, '改穿童年布衣'), '童年布衣')
})

test('只有儿童造型时保留常驻角色，标明仅供闪回的服装不用于当下', () => {
  const { p, context } = fixture()
  const child = p.assets[1]
  p.assets = [child]
  const select = () => context({ characters: ['阿秋'], description: '阿秋看向窗外' }).designs
  assert.deepEqual(select(), [child])
  p.assets = [{ ...child, description: '仅用于闪回' }]
  assert.deepEqual(select(), [])
})
