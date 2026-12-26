import assert from 'node:assert/strict'
import test from 'node:test'
import { BackgroundTasks } from '../src/background.ts'
import { imageSteps, perform, type Step } from '../src/generate.ts'
import { acceptTake, snapshot, type RenderRun } from '../src/localTake.ts'
import { jobLocks, mergeProductionResult } from '../src/productionMerge.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import type { Asset, Project, Shot } from '../src/types.ts'

const scene = '雨巷'
function project() {
  const shot: Shot = {
    id: 'a',
    scene,
    camera: '近景',
    description: '推门。',
    characters: ['林晚'],
    dialogue: '',
    seconds: 3,
    video: new Blob(['原片']),
    renderRun: run('old'),
    videoSource: 'comfyui',
    takeState: 'approved',
  }
  const p = makeProject({
    title: '海风',
    prompt: '',
    audience: '',
    ratio: '16:9',
    references: [],
    agents: { director: 'demo', writer: 'demo', analyst: 'demo' },
    style: presets[0],
    episodes: [
      { ...emptyEpisode(), body: '推门。', shots: [shot, { ...shot, id: 'b', sourceTake: 'old' }] },
      { ...emptyEpisode(), body: '关门。', shots: [{ ...shot, id: 'c' }] },
    ],
  })
  const asset: Asset = {
    id: 'coat',
    kind: 'character',
    name: '林晚',
    variant: '雨衣',
    description: '黄色',
    episodes: [],
  }
  p.assets = [
    asset,
    { ...asset, id: 'copy', episodes: [2] },
    { ...asset, id: 'dress', name: ' 林晚 ', variant: '长裙' },
    { ...asset, id: 'boat', kind: 'scene', name: '渡轮', episodes: [2] },
    { ...asset, id: 'alley', kind: 'scene', name: scene },
    { ...asset, id: 'key', kind: 'prop', name: '钥匙' },
  ]
  return p
}

const image: Step = { action: 'image', id: 'coat', index: 0, label: '形象' }
const video: Step = { action: 'video', id: 'a', index: 0, label: '视频' }
const shots: Step = { action: 'shots', index: 0, label: '分镜' }
function run(id: string) {
  return { id, created: 1, seed: 17, model: '本机', attempt: 0 } as RenderRun
}
function updateShot(p: Project, patch: Partial<Shot>): Project {
  const [first, second] = p.episodes
  return {
    ...p,
    episodes: [{ ...first, shots: [{ ...first.shots[0], ...patch }, ...first.shots.slice(1)] }, second],
  }
}

test('不同集可共读形象，按资产或同名角色互斥，重拆后自动配图预留全部潜在参考', () => {
  const p = project()
  const [pair] = imageSteps(p, 0, [{ ids: ['coat', 'copy'], second: ['dress'] }])
  assert.deepEqual(
    new Set(jobLocks(p, [pair])),
    new Set(['asset:coat', 'asset:copy', 'asset:dress', 'character:林晚']),
  )
  assert.deepEqual(jobLocks(p, [{ ...image, id: 'dress' }]), ['asset:dress', 'character:林晚'])
  const keys = jobLocks(p, [video], '拿着钥匙')!
  assert.ok(
    keys.includes('episode:0') && keys.includes('read:asset:key') && keys.includes('read:character:林晚'),
  )
  assert.ok(!keys.includes('read:asset:boat'))
  const second = jobLocks(p, [{ action: 'frames', index: 1, id: 'c' }])!
  assert.ok(second.includes('episode:1') && second.includes('read:character:林晚'))
  const text = jobLocks(p, [shots])!
  assert.ok(text.includes('read:assetDescription:coat') && !text.includes('read:assetDescription:boat'))
  assert.ok(!text.includes('read:asset:coat'))
  const planned = jobLocks(p, [shots, { action: 'frames', index: 0, planned: true }])!
  assert.ok(p.assets.every((a) => planned.includes('read:asset:' + a.id)))
  assert.equal(planned.filter((k) => k === 'episode:0').length, 1)
  assert.equal(jobLocks(p, [image, { ...shots, action: 'body' }]), undefined)
  assert.equal(jobLocks(p, [{ ...image, id: 'missing' }]), undefined)
})

test('实际手动队列允许两集共读同一角色，配图可与文字分镜并行，修改描述需等文字分镜结束', (t) => {
  const p = project()
  const queue = new BackgroundTasks()
  t.mock.method(queue, 'remember', () => {})
  const first = queue.begin(p.id, { title: '视频', kind: 'video', locks: jobLocks(p, [video]) })!
  assert.ok(first)
  assert.equal(queue.canBegin(p.id, jobLocks(p, [{ action: 'frames', index: 1 }])), true)
  assert.equal(queue.canBegin(p.id, jobLocks(p, [{ ...image, id: 'dress' }])), false)
  assert.equal(queue.canBegin(p.id, jobLocks(p, [shots])), false)
  first.end()
  const text = queue.begin(p.id, { title: '分镜', kind: 'shots', locks: jobLocks(p, [shots]) })!
  assert.ok(text)
  const keys = jobLocks(p, [image])!
  const edit = [...keys, 'assetDescription:coat']
  assert.equal(queue.canBegin(p.id, keys), true)
  assert.equal(queue.canBegin(p.id, edit), false)
  text.end()
  assert.equal(queue.canBegin(p.id, edit), true)
})

test('两组形象乱序完成，双造型和复用目标一起更新，不回滚消息、另一组图片和分镜', () => {
  const input = project()
  const [pair, other] = imageSteps(input, 0, [
    { ids: ['coat', 'copy'], second: ['dress'] },
    { ids: ['boat'] },
  ])
  const result = { ...input, assets: input.assets.map((a) => ({ ...a, image: a.id })) }
  const latest = updateShot(input, { description: '从船上跳到码头。' })
  latest.messages = [{ role: 'user', text: '继续' }]
  latest.updated++
  const first = mergeProductionResult(latest, input, result, other)
  assert.deepEqual(
    first.assets.map((a) => a.image),
    [undefined, undefined, undefined, 'boat', undefined, undefined],
  )
  const merged = mergeProductionResult(first, input, result, pair)
  assert.deepEqual(
    merged.assets.map((a) => a.image),
    ['coat', 'copy', 'dress', 'boat', undefined, undefined],
  )
  assert.equal(merged.assets[3], first.assets[3])
  assert.equal(merged.messages, latest.messages)
  assert.equal(merged.episodes, latest.episodes)
  assert.equal(merged.updated, latest.updated)
  assert.equal(input.assets[0].image, undefined)
  for (const assets of [
    input.assets.slice(1),
    input.assets.filter((a) => a.id !== 'dress'),
    input.assets.map((a) => (a.id === 'copy' ? { ...a, image: '手绘图' } : a)),
    input.assets.map((a) => (a.id === 'coat' ? { ...a, description: '红色' } : a)),
  ]) {
    assert.throws(() => mergeProductionResult({ ...input, assets }, input, result, pair), /变动/)
  }
})

test('跨集合并真实分镜和资产复用结果，外部改动参考图时拒绝复用', async () => {
  const p = project()
  p.assets[0].image = 'data:image/png;base64,YQ=='
  const [reuse] = imageSteps(p, 1, [{ ids: ['copy'], reuse: 'coat' }])
  const second = { ...shots, index: 1 }
  const signal = new AbortController().signal
  const [a, b, c] = await Promise.all([
    perform(p, shots, '', signal),
    perform(p, second, '', signal),
    perform(p, reuse, '', signal),
  ])
  const first = mergeProductionResult(p, p, a, shots)
  const next = mergeProductionResult(first, p, c, reuse)
  const merged = mergeProductionResult(next, p, b, second)
  assert.equal(merged.episodes[0].shots, a.episodes[0].shots)
  assert.equal(merged.episodes[1].shots, b.episodes[1].shots)
  assert.equal(merged.assets[1].image, p.assets[0].image)
  const assets = p.assets.map((item) => (item.id === 'coat' ? { ...item, image: '新图' } : item))
  assert.throws(() => mergeProductionResult({ ...p, assets }, p, c, reuse), /变动/)
})

test('导演逐批发布草稿允许覆盖自己的审查，分镜或资产设计变化则拒绝', () => {
  const input = project()
  const result = updateShot(input, { id: 'new', description: '另一版分镜' })
  result.episodes[0].shotSource = input.episodes[0].body
  const draft = updateShot(result, { audit: { limitation: '正在审查' } as Shot['audit'] })
  const latest = mergeProductionResult(input, input, draft, shots)
  assert.equal(
    mergeProductionResult(latest, input, result, shots).episodes[0].shots,
    result.episodes[0].shots,
  )
  for (const stale of [
    updateShot(draft, { dialogue: '手动编辑' }),
    updateShot(input, { video: new Blob(['另一版']) }),
    { ...input, assets: input.assets.map((a) => ({ ...a, name: '改名' })) },
    { ...input, episodes: [{ ...input.episodes[0], body: '改正文' }] },
    { ...input, episodes: [] },
  ])
    assert.throws(() => mergeProductionResult(stale, input, result, shots), /变动/)
})

test('本机回执、候选和临时首帧可完成回写，仅原版被替换时将后续镜头标记为待复审', () => {
  const input = project()
  const old = input.episodes[0].shots[0]
  const candidate = {
    ...old,
    video: new Blob(['新片']),
    renderRun: run('new'),
    firstFrame: '新首帧',
    autoFrameKey: 'source',
  }
  const latest = updateShot(input, {
    pendingRun: candidate.renderRun,
    firstFrame: candidate.firstFrame,
    autoFrameKey: candidate.autoFrameKey,
    alternative: snapshot(candidate),
    videoOutdated: true,
  })
  latest.messages = [{ role: 'user', text: '新消息' }]
  for (const takeState of ['approved', 'rejected'] as const) {
    const output = acceptTake(old, { ...candidate, takeState })
    const result = updateShot(input, output)
    const merged = mergeProductionResult(latest, input, result, video)
    const [first, next] = merged.episodes[0].shots
    assert.equal(first.pendingRun, undefined)
    assert.equal(first.video, takeState === 'approved' ? candidate.video : old.video)
    assert.equal(first.alternative?.video, takeState === 'approved' ? old.video : candidate.video)
    assert.equal(next.videoOutdated, takeState === 'approved' ? true : undefined)
    assert.equal(merged.messages, latest.messages)
  }
})

test('拒绝已被替换的待查任务、镜头、输入或同镜手动修改，允许无关资产完成', () => {
  const input = project()
  const result = updateShot(input, { video: new Blob(['新片']), renderRun: run('new') })
  const assets = input.assets.map((a) => (a.id === 'boat' ? { ...a, image: '船' } : a))
  assert.equal(mergeProductionResult({ ...input, assets }, input, result, video).assets, assets)
  for (const latest of [
    updateShot(input, { pendingRun: run('other') }),
    updateShot(input, { pendingRun: run('new'), dialogue: '改变台词' }),
    updateShot(input, { pendingRun: run('new'), video: new Blob(['手动替换']) }),
    updateShot(input, { id: '替换镜头' }),
    updateShot(input, { firstFrame: '手动上传' }),
    { ...input, ratio: '9:16' },
    { ...input, id: '其他项目' },
    { ...input, assets: input.assets.map((a) => (a.id === 'coat' ? { ...a, image: '新造型' } : a)) },
  ])
    assert.throws(() => mergeProductionResult(latest, input, result, video), /变动/)
  assert.throws(() => mergeProductionResult(input, input, result, { ...shots, action: 'analyze' }), /独占/)
})

test('云视频缓存和本机二次返工不会被误判为用户换片', () => {
  const input = project()
  const cloud = updateShot(input, {
    video: new Blob(['云片']),
    seconds: 4,
    videoReceipt: 'token',
    renderRun: undefined,
  })
  const cached = updateShot(cloud, { timing: { state: 'uncertain', detail: '测试' } })
  assert.equal(
    mergeProductionResult(cached, input, cloud, video).episodes[0].shots[0].video,
    cloud.episodes[0].shots[0].video,
  )
  const second = { ...run('second'), parent: 'first', attempt: 1 as const }
  const latest = updateShot(input, {
    video: new Blob(['首次返工']),
    renderRun: run('first'),
    pendingRun: second,
  })
  const done = updateShot(input, { video: new Blob(['二次返工']), renderRun: second })
  const merged = mergeProductionResult(latest, input, done, video)
  assert.equal(merged.episodes[0].shots[0].video, done.episodes[0].shots[0].video)
  assert.equal(merged.episodes[0].shots[1].videoOutdated, true)
})
