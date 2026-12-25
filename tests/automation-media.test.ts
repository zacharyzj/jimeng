import assert from 'node:assert/strict'
import test from 'node:test'
import { runMedia, postPlan } from '../src/automationMedia.ts'
import type { WorkflowContext, WorkflowRequest } from '../src/automationTypes.ts'
import { prepareCut } from '../src/cutExport.ts'
import { emptyEpisode, makeProject } from '../src/project.ts'
import { activeAmbience } from '../src/shotAmbience.ts'
import type { Project, Shot } from '../src/types.ts'

function project() {
  const shots: Shot[] = ['走向码头。', '停在路口。'].map((description, i) => ({
    id: 'shot' + i,
    description,
    scene: '海边',
    camera: '特写',
    characters: ['阿青'],
    dialogue: '',
    seconds: 1,
    video: new Blob(['raw' + i], { type: 'video/mp4' }),
  }))
  return makeProject({
    title: '码头',
    prompt: '',
    audience: '',
    ratio: '9:16',
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    style: { name: '测试', prompt: '', image: '' },
    episodes: [{ ...emptyEpisode(), shots }, emptyEpisode()],
  })
}

function context(p: Project, params: Partial<WorkflowRequest> = {}) {
  const keys = new Set<string>(),
    saves: Project[] = []
  const controller = new AbortController()
  const ctx: WorkflowContext = {
    request: { projectId: p.id, episode: 1, requestId: 'fixture', action: 'generate_audio', ...params },
    done: (key) => keys.has(key),
    progress() {},
    note() {},
    save: async () => {},
    async checkpoint(next, key) {
      saves.push(next)
      keys.add(key)
    },
    signal: controller.signal,
    exportFile: async () => assert.fail('不应导出文件'),
  }
  return { ctx, keys, controller, saves }
}

test('环境音任务按集和单镜保存进度，恢复不重复渲染，不动其他镜头和音乐', async () => {
  const p = project()
  p.episodes[0].music = { prompt: '音乐', audio: new Blob(['bgm']), volume: 0.4 }
  const { ctx, saves } = context(p, { shot: 2 })
  const result = await runMedia(p, ctx)
  assert.equal(saves.length, 1)
  assert.equal(result.episodes[1], p.episodes[1])
  assert.equal(result.episodes[0].shots[0], p.episodes[0].shots[0])
  assert.equal(result.episodes[0].music, p.episodes[0].music)
  assert.ok(activeAmbience(result.episodes[0], 1)?.audio.size)
  assert.equal(await runMedia(result, ctx), result)
  const batch = context(p)
  const both = await runMedia(result, batch.ctx)
  assert.equal(batch.saves.length, 1)
  assert.ok(activeAmbience(both.episodes[0], 0)?.labels.includes('脚步'))
  assert.equal(both.episodes[0].shots[1], result.episodes[0].shots[1])
  const replace = context(p, { shot: 2, overwrite: true })
  const changed = await runMedia(both, replace.ctx)
  assert.notEqual(changed.episodes[0].shots[1].ambience, both.episodes[0].shots[1].ambience)
  assert.equal(changed.episodes[0].shots[0], both.episodes[0].shots[0])
})

test('取消或不存在的镜头没有写入，拒绝过期及未通过审查的镜头', async () => {
  const p = project()
  const { ctx, controller, saves } = context(p)
  controller.abort()
  await assert.rejects(runMedia(p, ctx), { name: 'AbortError' })
  await assert.rejects(runMedia(p, context(p, { shot: 3 }).ctx), /找不到/)
  await assert.rejects(runMedia(p, context(p, { episode: 2 }).ctx), /分镜/)
  assert.equal(saves.length, 0)
  const s = p.episodes[0].shots[0]
  s.takeState = 'rejected'
  await assert.rejects(runMedia(p, context(p, { action: 'export_episode' }).ctx), /未通过/)
  assert.throws(() => postPlan(s, ['upscale']), /未通过/)
  assert.throws(() => postPlan({ ...s, videoOutdated: true }, ['upscale']), /更新/)
})

test('后期默认复用处理结果，先增强后同步，静默镜头跳过，避免破坏已有同步', () => {
  const s = project().episodes[0].shots[0]
  s.processed = {
    video: s.video!,
    seconds: 1,
    fps: 48,
    width: 1920,
    height: 1080,
    upscale: true,
    deflicker: false,
    interpolate: true,
  }
  assert.equal(postPlan(s, ['upscale', 'interpolate']).process, false)
  assert.equal(postPlan(s, ['upscale'], true).process, true)
  assert.equal(postPlan(s, ['lipsync']).sync, false)
  assert.throws(() => postPlan({ ...s, dialogue: '你好' }, ['lipsync']), /配音/)
  s.dialogue = '你好'
  s.dubbing = { text: s.dialogue, audio: new Blob(), voice: 'Vivian', narration: false }
  s.synced = new Blob(['synced'])
  s.lipSync = { model: 'latentsync', afterPost: true }
  assert.throws(() => postPlan(s, ['keep']), /lipsync/)
  const plan = postPlan(s, ['keep', 'lipsync'])
  assert.equal(plan.sync, true)
  assert.equal(plan.process, true)
  assert.equal(plan.settings.restoreFaces, true)
  assert.equal(plan.settings.upscale, true)
  assert.equal(plan.settings.interpolate, true)
})

test('本机先增强再 LatentSync，暂停后只复核，不重复提交 GPU 作业', async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'FileReader')
  class Reader {
    result = ''
    onload = () => {}
    async readAsDataURL(blob: Blob) {
      this.result = 'data:' + blob.type + ';base64,' + btoa(await blob.text())
      this.onload()
    }
  }
  Object.defineProperty(globalThis, 'FileReader', { value: Reader, configurable: true })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'FileReader', old)
    else Reflect.deleteProperty(globalThis, 'FileReader')
  })
  const p = project()
  const s = p.episodes[0].shots[0]
  s.dialogue = '你好'
  s.dubbing = {
    text: s.dialogue,
    audio: new Blob(['speech'], { type: 'audio/wav' }),
    voice: 'Vivian',
    narration: false,
  }
  const calls: string[] = []
  const enhanced = 'data:video/mp4;base64,' + btoa('enhanced')
  const fetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.startsWith('data:')) return fetch(url, options)
    if (url === '/api/sound-status')
      return Response.json({
        value: { postprocess: { upscale: true, interpolate: true }, latentsync: { ready: true } },
      })
    assert.equal(url, '/api/sound')
    const data = JSON.parse(options.body as string)
    calls.push(data.kind)
    if (data.kind === 'postprocess') {
      assert.equal(data.video, 'data:video/mp4;base64,' + btoa('raw0'))
      assert.ok(data.upscale && data.interpolate)
      return Response.json({ value: { width: 1920, height: 1080, seconds: 1, fps: 48, video: enhanced } })
    }
    assert.equal(data.kind, 'sync')
    assert.equal(data.video, enhanced)
    assert.equal(data.model, 'latentsync')
    return Response.json({ value: 'data:video/mp4;base64,' + btoa('synced') })
  })
  const { ctx, controller, saves } = context(p, {
    action: 'postprocess',
    shot: 1,
    overwrite: true,
    effects: ['interpolate', 'upscale', 'lipsync'],
  })
  const persist = ctx.checkpoint
  ctx.checkpoint = async (...args) => {
    await persist(...args)
    controller.abort()
  }
  await assert.rejects(runMedia(p, ctx), { name: 'AbortError' })
  assert.equal(saves.length, 1)
  const resumed = await runMedia(saves[0], {
    ...ctx,
    signal: new AbortController().signal,
    checkpoint: persist,
  })
  const ready = resumed.episodes[0].shots[0]
  assert.equal(ready.video, s.video)
  assert.equal(ready.lipSync?.afterPost, true)
  assert.equal(ready.lipSync?.audit?.provider, 'demo')
  assert.equal(await ready.synced?.text(), 'synced')
  assert.equal(ready.processed?.fps, 48)
  assert.equal(resumed.episodes[0].shots[1], p.episodes[0].shots[1])
  assert.deepEqual(calls, ['postprocess', 'sync'])
})

test('导出前临时使用已通过的版本和字幕选项，单镜不要求其他视频齐全', async () => {
  const p = project(),
    ep = p.episodes[0],
    signal = new AbortController().signal
  ep.shots[0].takeState = 'rejected'
  ep.shots[0].lastApproved = { video: new Blob(['passed']), takeState: 'approved' }
  ep.shots[1].video = undefined
  ep.subtitles = { enabled: false, shots: { shot0: { text: '海面' } } }
  const cut = await prepareCut(p, ep, signal, 0, true)
  assert.equal(await cut.shots[0].video!.text(), 'passed')
  assert.equal(cut.subtitles?.enabled, true)
  assert.equal(cut.subtitles?.shots.shot0.text, '海面')
  assert.equal(ep.shots[0].takeState, 'rejected')
  assert.equal(ep.subtitles.enabled, false)
  await assert.rejects(prepareCut(p, ep, signal), /镜头 2 缺少视频/)
})
