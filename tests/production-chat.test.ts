import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject, presets } from '../src/project.ts'
import { defaultVideoPrompt } from '../src/skills.ts'
import {
  applyProductionEdits,
  parseProductionEdits,
  productionBrief,
  productionConflict,
} from '../src/productionChat.ts'
import type { Shot } from '../src/types.ts'

function project() {
  const shot: Shot = {
    id: 'private-shot',
    scene: '月台',
    camera: '远景固定',
    characters: ['林冬'],
    description: '林冬取出车票',
    dialogue: '林冬：回来啦。',
    seconds: 4,
  }
  const p = makeProject({
    title: '回程',
    audience: '都市青年',
    style: presets[0],
    prompt: '',
    ratio: '9:16',
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    references: [{ name: 'private.txt', type: 'text', data: 'private-data' }],
    episodes: [
      { title: '启程', outline: '离家', body: '坐上慢车', shots: [] },
      {
        title: '重逢',
        outline: '接站',
        body: '车站起雾了',
        shots: [
          shot,
          {
            ...shot,
            id: 'private-shot-two',
            videoPrompt: '升格慢推至车票',
            firstFrame: 'private-frame',
            video: new Blob(['private-video']),
            synced: new Blob(['private-sync']),
            dubbing: { audio: new Blob(['audio']), voice: 'Vivian', text: '回来啦。', narration: false },
          },
        ],
        music: { audio: new Blob(['private-music']), prompt: 'private-score', volume: 0.1 },
      },
    ],
  })
  p.assets = [
    { id: 'private-one', kind: 'prop', name: '旧信', variant: '', description: '红邮戳', episodes: [1] },
    {
      id: 'private-two',
      kind: 'character',
      name: '林冬',
      variant: '冬装',
      description: '棕色大衣',
      image: 'private-image',
      episodes: [2],
    },
  ]
  return p
}

const asset = { kind: 'assets', asset: 'private-two' } as const
const shots = { kind: 'shots', episode: 2, shot: 'private-shot-two' } as const
const video = { ...shots, kind: 'video' } as const

test('制作对话只带任务所需文字和绝对序号，未将媒体、附件和本机 ID 放入提示词', () => {
  const p = project()
  const art = productionBrief(p, asset)
  const board = productionBrief(p, shots)
  const prompt = productionBrief(p, video)
  assert.doesNotMatch(art + board + prompt, /private-|private\.txt|坐上慢车/)
  assert.match(art, /接站/)
  assert.doesNotMatch(art, /车站起雾了|离家/)
  assert.match(art, /"asset":2/)
  assert.match(board, /车站起雾了/)
  assert.match(board, /棕色大衣/)
  assert.doesNotMatch(board, /红邮戳|升格慢推至车票/)
  assert.match(prompt, /"shot":2/)
  assert.match(prompt, /升格慢推至车票/)
  assert.ok(prompt.includes(defaultVideoPrompt(p.episodes[1].shots[0])))
  assert.throws(() => productionBrief(p, { ...video, shot: 'removed' }))
  assert.throws(() => productionBrief(p, { ...shots, episode: 3 }))
})

test('资产修改预览只读，应用时按本机 ID 定位，保留原图并提示重新生成', () => {
  const p = project()
  const edits = parseProductionEdits(p, asset, [{ asset: 2, description: '  灰色风衣  ' }])
  const source = p.assets[1]
  assert.equal(source.description, '棕色大衣')
  assert.equal(edits[0].original, source.description)
  assert.equal(edits[0].value, '灰色风衣')
  const reordered = { ...p, assets: p.assets.toReversed() }
  const next = applyProductionEdits(reordered, edits)
  assert.deepEqual(next.assets[0], { ...source, description: '灰色风衣', imageOutdated: true })
  assert.equal(next.assets[1], p.assets[0])
  assert.equal(next.episodes, p.episodes)
  assert.ok(productionConflict(next, edits[0]))
  assert.ok(productionConflict({ ...p, assets: [] }, edits[0]))
})

test('分镜逐字段提案，按需清除覆盖的运镜提示词，保留视频、首帧、配音和配乐', () => {
  const p = project()
  const old = p.episodes[1].shots[1]
  const edits = parseProductionEdits(p, shots, [
    {
      shot: 2,
      scene: old.scene,
      characters: ['林冬', '妹妹', '妹妹'],
      camera: '推近',
      seconds: 5,
      dialogue: '',
    },
  ])
  assert.deepEqual(
    edits.map((c) => c.field),
    ['characters', 'camera', 'seconds', 'dialogue'],
  )
  assert.equal(edits[0].value, '林冬、妹妹')
  const next = applyProductionEdits(p, edits)
  assert.deepEqual(next.episodes[1].shots[1], {
    ...old,
    camera: '推近',
    characters: ['林冬', '妹妹'],
    dialogue: '',
    seconds: 5,
    videoOutdated: true,
    videoPrompt: undefined,
  })
  assert.equal(next.episodes[0], p.episodes[0])
  assert.equal(next.episodes[1].shots[0], p.episodes[1].shots[0])
  assert.equal(next.episodes[1].music, p.episodes[1].music)
  assert.equal(old.videoPrompt, '升格慢推至车票')
  const [empty] = parseProductionEdits(p, shots, [{ shot: 2, characters: [] }])
  const changed = applyProductionEdits(p, [empty]).episodes[1].shots[1]
  assert.deepEqual(changed.characters, [])
  assert.equal(changed.videoPrompt, old.videoPrompt)
})

test('视频提示词按镜头读取默认值或当前定制，应用后不改写分镜', () => {
  const p = project()
  const old = p.episodes[1].shots
  const edits = parseProductionEdits(p, { kind: 'video', episode: 2 }, [
    { shot: 1, videoPrompt: '俯拍列车进站' },
    { shot: 2, videoPrompt: '侧面跟拍林冬取票' },
  ])
  assert.equal(edits[0].original, defaultVideoPrompt(old[0]))
  assert.equal(edits[1].original, old[1].videoPrompt)
  const revised = applyProductionEdits(p, edits).episodes[1].shots
  assert.ok(!revised[0].videoOutdated)
  assert.deepEqual(revised[1], { ...old[1], videoPrompt: edits[1].value, videoOutdated: true })
  assert.deepEqual(parseProductionEdits(p, video, []), [])
  assert.deepEqual(parseProductionEdits(p, video, [{ shot: 2, videoPrompt: old[1].videoPrompt }]), [])
})

test('拒绝不在本次范围内的目标、非法时长、注入字段及重复建议', () => {
  const p = project()
  for (const row of [
    null,
    [],
    {},
    { shot: 2 },
    { shot: 1, camera: '拉远' },
    { shot: 3, camera: '拉远' },
    { shot: '2', camera: '拉远' },
    { shot: 2, scene: ' ' },
    { shot: 2, dialogue: 42 },
    { shot: 2, characters: [''] },
    { shot: 2, characters: ['甲、乙'] },
    { shot: 2, characters: '林冬' },
    { shot: 2, video: 'unknown' },
    { shot: 2, constructor: 'bad' },
    { shot: 2, seconds: 2 },
    { shot: 2, seconds: 3.5 },
    { shot: 2, seconds: '5' },
    { shot: 2, seconds: 9 },
  ])
    assert.throws(() => parseProductionEdits(p, shots, [row]))
  assert.throws(() => parseProductionEdits(p, asset, [{ asset: 1, description: 'x' }]))
  assert.throws(() => parseProductionEdits(p, asset, [{ asset: 2, description: 'x', image: 'y' }]))
  assert.throws(() => parseProductionEdits(p, video, [{ shot: 2, description: 'x' }]))
  assert.throws(() =>
    parseProductionEdits(p, shots, [
      { shot: 2, camera: 'x' },
      { shot: 2, camera: 'y' },
    ]),
  )
})

test('改稿过期或切换到本地视频后，拒绝整批冲突建议', () => {
  const p = project()
  p.mediaAgents = { image: { provider: 'demo' }, video: { provider: 'gemini' } }
  const edits = parseProductionEdits(p, shots, [{ shot: 2, camera: '拉远', seconds: 6 }])
  const local = {
    ...p,
    mediaAgents: { image: { provider: 'demo' }, video: { provider: 'comfyui' } },
  } as const
  assert.throws(() => parseProductionEdits(local, shots, [{ shot: 2, seconds: 6 }]), /5 秒/)
  assert.ok(productionConflict(local, edits[1]))
  assert.throws(() => applyProductionEdits(local, edits))
  assert.equal(p.episodes[1].shots[1].camera, '远景固定')
  p.episodes[1].shots[1].camera = '手动调整'
  assert.throws(() => applyProductionEdits(p, edits))
  assert.equal(p.episodes[1].shots[1].seconds, 4)
  p.episodes[1].shots.pop()
  assert.ok(productionConflict(p, edits[1]))
})

test('分镜提案不能覆盖用户后续接受的新版视频提示词，同轮分镜可分项采纳', () => {
  const p = project()
  const [camera, action] = parseProductionEdits(p, shots, [{ shot: 2, camera: '拉远', description: '抬头' }])
  const prompts = parseProductionEdits(p, video, [{ shot: 2, videoPrompt: '俯拍林冬抬头' }])
  const revised = applyProductionEdits(p, prompts)
  assert.ok(productionConflict(revised, camera))
  assert.throws(() => applyProductionEdits(revised, [action]))
  const partial = applyProductionEdits(p, [camera])
  assert.equal(productionConflict(partial, action), false)
  assert.equal(applyProductionEdits(partial, [action]).episodes[1].shots[1].description, '抬头')
})
