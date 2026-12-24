import assert from 'node:assert/strict'
import test from 'node:test'
import { demoResult } from '../src/demo.ts'
import { shotTier } from '../src/media.ts'
import { applyProductionEdits, parseProductionEdits, productionBrief } from '../src/productionChat.ts'
import { makeProject, presets } from '../src/project.ts'
import { buildPrompt, parseImportedShots, parseResult } from '../src/skills.ts'
import type { Project, Shot } from '../src/types.ts'

const plain: Shot = {
  id: 'local-shot-1',
  camera: '中景',
  scene: '回廊',
  characters: ['阿梨'],
  description: '阿梨在桌前坐下。',
  dialogue: '',
  seconds: 4,
}
const face = { ...plain, id: 'local-shot-2', camera: '大特写', description: '阿梨的双眼盈满泪水。' }

function project(shots: Shot[] = []) {
  return makeProject({
    title: '旧信',
    style: presets[0],
    prompt: '',
    ratio: '9:16',
    audience: '',
    agents: { director: 'demo', writer: 'demo', analyst: 'demo' },
    references: [],
    episodes: [
      { title: '来信', body: '场1-1 日 外 回廊\n出场人物：阿梨\n△ 阿梨走到桌前。', outline: '', shots },
    ],
  })
}

const read = (p: Project, shots: unknown[]) =>
  parseResult(p, 'shots', 0, JSON.stringify({ shots })).episodes![0].shots

test('导演逐镜说明档位，保留合法建议、限制理由长度，拒绝模型篡改手动选择', () => {
  const p = project()
  const prompt = buildPrompt(p, 'shots', 0, '')
  for (const word of ['directorTier', 'standard', 'premium', 'tierReason', '大特写', '群像', '高潮'])
    assert.ok(prompt.includes(word))
  const [a, b, c] = read(p, [
    { ...plain, directorTier: 'premium', tierReason: ' 桌面线索决定真相。  ', tierOverride: 'standard' },
    { ...face, directorTier: 'standard', tierReason: '线索已在上一镜交代。' },
    { ...plain, directorTier: 'premium', tierReason: '线索\n'.repeat(40) },
  ])
  assert.equal(a.directorTier, 'premium')
  assert.equal(a.tierOverride, undefined)
  assert.equal(a.tierReason, '桌面线索决定真相。')
  assert.equal(b.directorTier, 'standard')
  assert.ok(c.tierReason && [...c.tierReason].length <= 30 && !c.tierReason.includes('\n'))
})

test('新生成的分镜缺少可靠分级时按画面任务兜底，旧工程及旧成片不自动升级', () => {
  const p = project([face])
  const shots = read(p, [
    { ...plain, directorTier: 'bogus', tierReason: '不可信' },
    face,
    { ...plain, description: '仪仗队列缓缓走进长廊。' },
    { ...plain, description: '吊灯坠落，撞碎木桌。' },
    { ...plain, expectation: '真相揭晓，留下悬念。' },
  ])
  assert.deepEqual(shots.map(shotTier), ['standard', 'premium', 'premium', 'premium', 'premium'])
  assert.ok(shots.every((s) => s.tierReason && s.tierReason !== '不可信'))
  assert.equal(p.episodes[0].shots[0].directorTier, undefined)
  assert.equal(shotTier(face), 'standard')
  const [legacy] = parseImportedShots([{ ...face, directorTier: 'premium', tierOverride: 'premium' }], 5)
  assert.equal(legacy.directorTier, undefined)
  assert.equal(legacy.tierOverride, undefined)
  assert.ok(demoResult(p, 'shots', 0, '').episodes![0].shots.every((s) => s.directorTier && s.tierReason))
})

test('重新分镜按内容匹配已有手动档位，顺序调整和新镜头不串档', () => {
  const p = project([{ ...face, tierOverride: 'standard' }, plain])
  const [a, b] = read(p, [plain, { ...face, camera: '特写', directorTier: 'premium' }])
  assert.equal(a.tierOverride, undefined)
  assert.equal(b.directorTier, 'premium')
  assert.equal(b.tierOverride, 'standard')
  assert.equal(shotTier(b), 'standard')
  const [c] = read(p, [{ ...face, description: '另一个镜头' }])
  assert.equal(c.tierOverride, undefined)
})

test('分镜返工随采纳更新导演建议，手动选择优先且旧项目不凭空分级', () => {
  const p = project([{ ...plain, tierOverride: 'standard', storyFirst: true }, face])
  const target = { kind: 'shots', episode: 1 } as const
  const prompt = productionBrief(p, target)
  assert.match(prompt, /directorTier/)
  assert.doesNotMatch(prompt, /tierOverride|local-shot/)
  const edits = parseProductionEdits(p, target, [
    { shot: 1, voiceDirection: '急促', directorTier: 'premium', tierReason: '突然揭晓真相。' },
    { shot: 2, camera: '仰角' },
  ])
  assert.equal(edits.length, 2)
  assert.equal(p.episodes[0].shots[0].directorTier, undefined)
  const [a, b] = applyProductionEdits(p, edits).episodes[0].shots
  assert.equal(a.directorTier, 'premium')
  assert.equal(a.tierReason, '突然揭晓真相。')
  assert.equal(shotTier(a), 'standard')
  assert.equal(a.framesOutdated, undefined)
  assert.equal(b.directorTier, undefined)
  assert.throws(() => parseProductionEdits(p, target, [{ shot: 1, tierOverride: 'premium' }]))
  assert.throws(() =>
    parseProductionEdits(p, { ...target, kind: 'video' }, [{ shot: 1, directorTier: 'premium' }]),
  )
})

test('仅精品档使用本机时分镜返工同样限制到五秒', () => {
  const p = project([plain])
  p.shotLength = 8
  p.mediaAgents = {
    image: { provider: 'demo' },
    video: { provider: 'gemini' },
    premiumVideo: { provider: 'comfyui' },
  }
  const target = { kind: 'shots', episode: 1 } as const
  assert.match(productionBrief(p, target), /3 到 5/)
  assert.throws(() => parseProductionEdits(p, target, [{ shot: 1, seconds: 6 }]), /5 秒/)
})
