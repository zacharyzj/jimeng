import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { autoFrameKey, needsAutoFrame } from '../src/autoFrame.ts'
import { perform, type Step } from '../src/generate.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import { assetsForShot } from '../src/skills.ts'
import type { Asset, Reference, Shot } from '../src/types.ts'

const png = (name: string) => 'data:image/png;base64,' + btoa(name)
const frame = png('new-frame')
const video = 'data:video/mp4;base64,' + btoa('new-video')
const job: Step = { action: 'video', index: 1, id: 'shot', label: '第二集' }
const signal = new AbortController().signal

function project() {
  const shot: Shot = {
    id: 'shot',
    scene: '月台',
    camera: '俯拍缓推',
    description: '小夏接过车票',
    dialogue: '小夏：别走。',
    characters: ['小夏'],
    seconds: 4,
    video: new Blob(['old']),
    videoSource: 'demo',
    synced: new Blob(['sync']),
  }
  const p = makeProject({
    title: '归来',
    audience: '',
    prompt: '',
    references: [],
    ratio: '9:16',
    style: presets[0],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [emptyEpisode(), { ...emptyEpisode(), shots: [shot] }],
  })
  p.mediaAgents = { image: { provider: 'gemini' }, video: { provider: 'comfyui', resolution: '720p' } }
  p.memory = '全剧使用暖色'
  const asset = (
    id: string,
    kind: Asset['kind'],
    name: string,
    variant: string,
    episodes: number[],
  ): Asset => ({
    id,
    name,
    variant,
    kind,
    episodes,
    description: variant + '材质',
    image: png(id),
  })
  p.assets = [
    asset('ticket', 'prop', '车票', '纸质', []),
    asset('scene', 'scene', '月台', '老站', [2]),
    asset('other', 'character', '阿明', '校服', [2]),
    asset('old', 'character', '小夏', '蓝裙', [1]),
    asset('new', 'character', '小夏', '黄衣', [2]),
  ]
  return { p, shot }
}

type Request = { provider: string; model?: string; ratio: string; prompt: string; refs: Reference[] }
function localApi(t: TestContext, respond?: (path: string) => Response | undefined) {
  const calls: { path: string; data: Request; signal: AbortSignal | null | undefined }[] = []
  const dataUrl = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path.startsWith('data:')) return dataUrl(path)
    assert.ok(path === '/api/image' || path === '/api/video')
    calls.push({ path, data: JSON.parse(String(options.body)), signal: options.signal })
    return respond?.(path) ?? Response.json({ value: path === '/api/image' ? frame : video })
  })
  return calls
}

test('Wan 先以本集角色和场景在本机合成单幅首帧，只将结果交给视频服务', async (t) => {
  const { p, shot } = project()
  const calls = localApi(t)
  const progress: string[] = []
  const next = await perform(p, job, '加强逆光', signal, {
    onStage: (stage) => progress.push(stage),
    onFrame: (data, key) => {
      assert.equal(data, frame)
      assert.equal(key, autoFrameKey(p, shot, '加强逆光'))
      progress.push('saved')
    },
  })
  assert.deepEqual(progress, ['frame', 'saved', 'video'])
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/image', '/api/video'],
  )
  const [klein, wan] = calls.map((c) => c.data)
  assert.ok(
    calls.every((c) => c.signal === signal && c.data.provider === 'comfyui' && c.data.ratio === p.ratio),
  )
  assert.equal(klein.model, 'flux-2-klein-4b')
  assert.deepEqual(
    klein.refs.map((ref) => ref.data),
    [png('new'), png('scene')],
  )
  for (const text of [
    shot.description,
    shot.camera,
    shot.dialogue,
    shot.scene,
    '黄衣材质',
    '老站材质',
    '加强逆光',
    p.ratio,
    p.memory,
    p.style.prompt,
  ]) {
    assert.ok(klein.prompt.includes(text), text)
  }
  assert.doesNotMatch(klein.prompt, /蓝裙|阿明|data:image/)
  assert.deepEqual(wan.refs, [{ name: '镜头首帧', type: 'image', data: frame }])
  const result = next.episodes[1].shots[0]
  assert.equal(result.firstFrame, frame)
  assert.equal(result.videoSource, 'comfyui')
  assert.equal(result.synced, undefined)
  assert.equal(await result.video!.text(), 'new-video')
  assert.equal(shot.firstFrame, undefined)
  assert.equal(await shot.video!.text(), 'old')
})

test('双人以出镜顺序参考两人，明确造型可以复用其他集的服装，忽略过期参考图', async (t) => {
  const { p, shot } = project()
  shot.characters.push('阿明')
  const calls = localApi(t)
  await perform(p, job, '小夏改穿蓝裙', signal)
  assert.deepEqual(
    calls[0].data.refs.map((ref) => ref.data),
    [png('old'), png('other')],
  )
  assert.doesNotMatch(calls[0].data.prompt, /黄衣/)
  shot.videoPrompt = '蓝裙掠过站台，平视特写'
  assert.ok(assetsForShot(p, shot).some((a) => a.id === 'old'))
  p.assets[3].imageOutdated = true
  await perform(p, job, '', signal)
  assert.deepEqual(
    calls[2].data.refs.map((ref) => ref.data),
    [png('other'), png('scene')],
  )
  assert.match(calls[2].data.prompt, /蓝裙掠过站台/)
  assert.doesNotMatch(calls[2].data.prompt, /黄衣|俯拍缓推|接过车票/)
})

test('空镜不引入人物，无可用配图也能合成，关闭的项目记忆不发送', async (t) => {
  const { p, shot } = project()
  Object.assign(shot, { characters: [], dialogue: '', description: '月光落上轨道' })
  p.memoryEnabled = false
  const calls = localApi(t)
  await perform(p, job, '', signal)
  assert.deepEqual(
    calls[0].data.refs.map((ref) => ref.data),
    [png('scene')],
  )
  p.assets = []
  await perform(p, job, '', signal)
  assert.deepEqual(calls[2].data.refs, [])
  assert.match(calls[2].data.prompt, /空镜/)
  assert.doesNotMatch(calls[2].data.prompt, /小夏|阿明|全剧使用暖色/)
})

test('指定首帧始终优先，已有自动首帧仅在有效输入相同时复用', async (t) => {
  const { p, shot } = project()
  assert.equal(needsAutoFrame(p, shot, ''), true)
  shot.firstFrame = png('manual')
  assert.equal(needsAutoFrame(p, shot, '特写'), false)
  const calls = localApi(t)
  await perform(p, job, '特写', signal)
  assert.equal(calls[0].path, '/api/video')
  assert.equal(calls[0].data.refs[0].data, shot.firstFrame)
  shot.autoFrameKey = autoFrameKey(p, shot, '')
  assert.equal(needsAutoFrame(p, shot, ''), false)
  assert.equal(needsAutoFrame(p, shot, '补充'), true)
  assert.equal(needsAutoFrame(p, { ...shot, videoPrompt: '返工' }, ''), true)
  assert.equal(needsAutoFrame({ ...p, ratio: '16:9' }, shot, ''), true)
  assert.equal(needsAutoFrame(p, { ...shot, dialogue: '新对白' }, ''), true)
  p.assets[2].image = png('other-look')
  assert.equal(needsAutoFrame(p, shot, ''), false)
  p.assets[4].image = png('abc')
  assert.equal(needsAutoFrame(p, shot, ''), true)
  await perform(p, job, '', signal)
  assert.deepEqual(
    calls.slice(1).map((c) => c.path),
    ['/api/image', '/api/video'],
  )
  p.mediaAgents!.video.provider = 'gemini'
  assert.equal(needsAutoFrame(p, shot, ''), false)
})

test('Wan 失败不修改原片，已单独保存的首帧重试时无需再次合成', async (t) => {
  const { p, shot } = project()
  const original = structuredClone(shot)
  let retained: Partial<Shot> = {}
  let fail = true
  const calls = localApi(t, (path) =>
    path === '/api/video' && fail ? Response.json({ error: 'Wan 失败' }) : undefined,
  )
  await assert.rejects(
    perform(p, job, '', signal, {
      onFrame: (firstFrame, autoFrameKey) => {
        retained = { firstFrame, autoFrameKey }
      },
    }),
    /Wan 失败/,
  )
  assert.deepEqual(shot, original)
  assert.equal(retained.firstFrame, frame)
  assert.ok(retained.autoFrameKey)
  Object.assign(shot, retained)
  fail = false
  await perform(p, job, '', signal)
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/image', '/api/video', '/api/video'],
  )
})

test('真人物参考与导演提示词分别失效，失败重试不重复调用已完成的步骤', async (t) => {
  const { p, shot } = project()
  p.agents.director = 'codex'
  const calls: string[] = []
  const fetchData = globalThis.fetch
  let fail = true
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path.startsWith('data:')) return fetchData(path)
    calls.push(path)
    if (path === '/api/text')
      return Response.json({
        value: JSON.stringify({ frame: 'Frame ' + calls.length, motion: 'Actor raises her hand.' }),
      })
    if (path === '/api/image') return Response.json({ value: frame })
    assert.equal(path, '/api/video')
    assert.equal(JSON.parse(String(init.body)).prompt, 'Actor raises her hand.')
    return fail ? Response.json({ error: 'Wan 中断' }) : Response.json({ value: video })
  })
  const retained: Partial<Shot> = {}
  await assert.rejects(
    perform(p, job, '', signal, {
      onDirection(draftDirection) {
        retained.draftDirection = draftDirection
      },
      onFrame(firstFrame, autoFrameKey) {
        Object.assign(retained, { firstFrame, autoFrameKey })
      },
    }),
    /Wan 中断/,
  )
  Object.assign(shot, retained)
  assert.equal(needsAutoFrame(p, shot, ''), false)
  fail = false
  const next = await perform(p, job, '', signal)
  const complete = next.episodes[1].shots[0]
  assert.deepEqual(calls.splice(0), ['/api/text', '/api/image', '/api/video', '/api/video'])
  assert.equal(complete.draftDirection, undefined)
  assert.equal(complete.direction?.frame, 'Frame 1')
  next.assets[4].image = png('new look')
  assert.equal(needsAutoFrame(next, complete, ''), true)
  const changed = await perform(next, job, '', signal)
  assert.deepEqual(calls.splice(0), ['/api/image', '/api/video'])
  await perform(changed, job, '镜头移向右侧', signal)
  assert.deepEqual(calls, ['/api/text', '/api/image', '/api/video'])
})

test('取消首帧预览不提交 Wan、不把候选图写成已接受的首帧', async (t) => {
  const { p, shot } = project()
  const abort = new AbortController()
  const calls = localApi(t)
  const before = structuredClone(shot)
  await assert.rejects(
    perform(p, { ...job, previewFrame: true }, '', abort.signal, {
      confirmFrame: async () => {
        abort.abort()
        return 'use'
      },
      onFrame: () => assert.fail('不应保存已取消的首帧'),
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/image'],
  )
  assert.deepEqual(shot, before)
})

test('合成失败或镜头时长不符时不提交视频，旧片、旧首帧和口型不动', async (t) => {
  const { p, shot } = project()
  shot.firstFrame = png('old')
  shot.autoFrameKey = 'outdated'
  const calls = localApi(t, () => Response.json({ value: '' }))
  const original = structuredClone(shot)
  await assert.rejects(perform(p, job, '', signal), /首帧/)
  assert.deepEqual(shot, original)
  shot.seconds = 8
  await assert.rejects(perform(p, job, '', signal), /3 至 5 秒/)
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/api/image'],
  )
})

for (const phase of ['image', 'saved', 'video']) {
  test('取消 ' + phase + ' 阶段后不再提交下一步或覆盖旧视频', async (t) => {
    const { p, shot } = project()
    const original = structuredClone(shot)
    const abort = new AbortController()
    const calls = localApi(t, (path) => {
      if (path === '/api/' + phase) abort.abort()
      return undefined
    })
    let saved = false
    await assert.rejects(
      perform(p, job, '', abort.signal, {
        onFrame: () => {
          saved = true
          if (phase === 'saved') abort.abort()
        },
      }),
      { name: 'AbortError' },
    )
    assert.equal(saved, phase !== 'image')
    assert.equal(calls.length, phase === 'video' ? 2 : 1)
    assert.deepEqual(shot, original)
  })
}
