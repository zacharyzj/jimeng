import { strict as assert } from 'node:assert'
import { createHash, randomUUID } from 'node:crypto'
import { after, test, type TestContext } from 'node:test'
import { join } from 'node:path'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { wanSoundModel } from '../src/media.ts'
import { wanFiles, wanNodes, wanOutput } from './comfy-workflow.ts'
import { soundFiles, soundNodes } from './wan-sound.ts'

const home = mkdtempSync(join(process.cwd(), '.muxu-local-runs-'))
after(() => rmSync(home, { recursive: true, force: true }))
process.env.MUXU_STUDIO_HOME = home
const { comfyVideo, localVideoStatus, comfyStatus } = await import('./comfy.ts')
const { queryLocalVideo, runLocalVideo, RenderFailure } = await import('./local-video.ts')
const { generateVideo } = await import('./providers.ts')
const signal = new AbortController().signal
const frame = {
  mime_type: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
const base = { prompt: '橘猫背着兔子背包', seconds: 3, ratio: '9:16', frame }
const fresh = () => ({ id: randomUUID(), seed: 314159 })
const mp4 = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex')
const output = 'data:video/mp4;base64,' + mp4.toString('base64')
const cache = (id: string, suffix = '.json') => join(home, 'local-video-jobs', id + suffix)
const receipt = (id: string) => JSON.parse(readFileSync(cache(id), 'utf8'))
function mock(t: TestContext) {
  const info: Record<
    string,
    { input: { required: Record<string, unknown>; optional?: Record<string, unknown> } }
  > = Object.fromEntries([...wanNodes, ...soundNodes].map((name) => [name, { input: { required: {} } }]))
  info.UNETLoader.input.required.unet_name = [[wanFiles.unet, soundFiles.unet]]
  info.CLIPLoader.input.required.clip_name = [[wanFiles.clip, soundFiles.clip]]
  info.VAELoader.input.required.vae_name = [[wanFiles.vae, soundFiles.vae]]
  info.WanSoundImageToVideo.input.optional = {
    control_video: [],
    ref_motion: [],
    audio_encoder_output: [],
    ref_image: [],
  }
  info.AudioEncoderLoader.input.required.audio_encoder_name = [[soundFiles.audio]]
  info.LoraLoaderModelOnly.input.required.lora_name = [
    [soundFiles.fast, soundFiles.speechDelta, soundFiles.poseDelta],
  ]
  const calls: string[] = []
  const prompts: { prompt_id: string; prompt: Record<string, { inputs: Record<string, unknown> }> }[] = []
  const job = randomUUID()
  const ctx = { calls, prompts, job, mode: 'done', submitted: () => {}, cancelStatus: 200 }
  t.mock.method(globalThis, 'fetch', async (raw: string, init: RequestInit) => {
    const path = new URL(raw).pathname
    calls.push(path)
    switch (path) {
      case '/system_stats':
        return Response.json({
          system: { comfyui_version: '0.9.0', pytorch_version: '2.8', argv: ['--secret', 'keep-private'] },
          devices: [],
        })
      case '/object_info':
        return Response.json(info)
      case '/upload/image':
        return Response.json({
          name: ((init.body as FormData).get('image') as File).name,
          type: 'input',
          subfolder: '',
        })
      case '/prompt':
        prompts.push(JSON.parse(String(init.body)))
        ctx.submitted()
        if (ctx.mode === 'lost') throw Error('connection lost')
        return Response.json({ prompt_id: job })
      case '/history/' + job:
      case '/history/' + prompts.at(-1)?.prompt_id: {
        if (ctx.mode === 'error') throw Error('connection lost')
        if (ctx.mode === 'failed')
          return Response.json({
            [job]: { status: { status_str: 'error', messages: ['CUDA out of memory'] } },
          })
        if (ctx.mode !== 'done') return Response.json({})
        const file = {
          type: 'output',
          subfolder: 'muxu',
          filename: prompts.at(-1)!.prompt_id + '_00001_.mp4',
        }
        return Response.json({
          [path.slice('/history/'.length)]: {
            status: { completed: true },
            outputs: { [wanOutput]: { videos: [file] } },
          },
        })
      }
      case '/view':
        return new Response(mp4, { headers: { 'content-type': 'video/mp4' } })
      case '/queue':
        if (ctx.mode === 'invalid-queue') return Response.json({})
        if (ctx.mode === 'done-after-queue') ctx.mode = 'done'
        return Response.json({ queue_running: ctx.mode === 'queued' ? [[2, job]] : [], queue_pending: [] })
      case '/api/jobs/' + job + '/cancel':
        if (ctx.cancelStatus === 0) throw Error('connection lost')
        if (ctx.mode === 'cancel-gone') return new Response('', { status: 404 })
        return Response.json({}, { status: ctx.cancelStatus })
      default:
        throw Error('unexpected path ' + path)
    }
  })
  return ctx
}

test('HTTP provider and direct callers share one seeded render across disconnects, duplicate calls and acknowledgments', async (t) => {
  const ctx = mock(t)
  const localRun = fresh()
  const { id, seed } = localRun
  const client = new AbortController()
  const request = { provider: 'comfyui', localRun }
  const refs = [{ name: 'frame', type: 'image' as const, data: 'data:image/png;base64,' + frame.data }]
  const first = () => generateVideo(base.prompt, refs, base.ratio, base.seconds, {}, client.signal, request)
  assert.equal((await comfyStatus()).localRuns, true)
  assert.equal((await localVideoStatus({ id })).state, 'missing')
  ctx.submitted = () => {
    const saved = receipt(id)
    assert.equal(saved.remote.job, ctx.prompts[0].prompt_id)
    assert.deepEqual(saved.recipe.workflow, ctx.prompts[0].prompt)
    client.abort()
  }
  assert.deepEqual(await Promise.all([first(), first()]), [output, output])
  assert.equal(ctx.prompts.length, 1)
  assert.ok(Object.values(ctx.prompts[0].prompt).some((n) => n.inputs.seed === seed))
  assert.ok(!ctx.calls.some((c) => c.endsWith('/cancel')))
  const status = await localVideoStatus({ id })
  assert.equal(status.state, 'done')
  assert.equal(status.cached, true)
  assert.equal(status.video, undefined)
  const run = receipt(id)
  const { recipe } = run
  assert.equal(run.remote.job, ctx.job)
  assert.equal(recipe.seed, seed)
  assert.equal(
    recipe.inputs.frame,
    createHash('sha256').update(Buffer.from(frame.data, 'base64')).digest('hex'),
  )
  assert.equal(recipe.environment.torch, '2.8')
  assert.ok(!JSON.stringify(run).includes('keep-private'))
  assert.ok(!JSON.stringify(run).includes(frame.data))
  assert.equal((await localVideoStatus({ id, action: 'fetch' })).video, output)
  assert.equal(await comfyVideo({ ...base, localRun }, signal), output)
  await assert.rejects(comfyVideo({ ...base, localRun: { id, seed: seed + 1 } }, signal), /绑定/)
  await assert.rejects(comfyVideo({ ...base, localRun, prompt: '兔子' }, signal), /绑定/)
  await assert.rejects(comfyVideo({ ...base, localRun, frame: { ...frame, data: 'AA==' } }, signal), /绑定/)
  assert.equal((await localVideoStatus({ id, action: 'ack' })).cached, false)
  assert.ok(!existsSync(cache(id, '.mp4')))
  await assert.rejects(comfyVideo({ ...base, localRun }, signal), /已保存/)
  assert.equal(ctx.prompts.length, 1)
  ctx.submitted = () => {}
  const replay = fresh()
  await comfyVideo({ ...base, localRun: replay }, signal)
  const other = receipt(replay.id).recipe
  assert.equal(recipe.fingerprint, other.fingerprint)
  assert.equal(recipe.workflowHash, other.workflowHash)
  assert.notDeepEqual(recipe.workflow, other.workflow)
})

test('history and queue reconcile a lost connection without a second POST', async (t) => {
  const ctx = mock(t)
  const localRun = fresh()
  const id = localRun.id
  ctx.mode = 'error'
  await assert.rejects(comfyVideo({ ...base, localRun }, signal), /连接中断/)
  assert.equal(receipt(id).remote.job, ctx.job)
  ctx.mode = 'queued'
  assert.equal((await localVideoStatus({ id })).state, 'pending')
  ctx.mode = 'absent'
  await assert.rejects(comfyVideo({ ...base, localRun }, signal), /未重复提交/)
  assert.equal((await localVideoStatus({ id })).state, 'unknown')
  ctx.mode = 'done'
  assert.equal((await localVideoStatus({ id, action: 'fetch' })).video, output)
  assert.equal((await localVideoStatus({ id })).cached, true)
  assert.equal(ctx.prompts.length, 1)
})

test('lost submission response recovers by server-generated token, not by client ID', async (t) => {
  const ctx = mock(t)
  const localRun = fresh()
  ctx.mode = 'lost'
  await assert.rejects(comfyVideo({ ...base, localRun }, signal), /连接中断/)
  assert.notEqual(ctx.prompts[0].prompt_id, localRun.id)
  ctx.mode = 'done'
  assert.equal(await comfyVideo({ ...base, localRun }, signal), output)
  assert.equal(ctx.prompts.length, 1)
})

test('failed history is terminal, explicit stop uses only the job-specific endpoint', async (t) => {
  const ctx = mock(t)
  const first = fresh()
  ctx.mode = 'failed'
  await assert.rejects(comfyVideo({ ...base, localRun: first }, signal), /显存/)
  assert.equal((await localVideoStatus({ id: first.id })).state, 'failed')
  const second = fresh()
  ctx.mode = 'error'
  await assert.rejects(comfyVideo({ ...base, localRun: second }, signal), /中断/)
  assert.equal((await localVideoStatus({ id: second.id, action: 'cancel' })).state, 'cancelled')
  await assert.rejects(comfyVideo({ ...base, localRun: second }, signal), /取消/)
  assert.deepEqual(
    ctx.calls.filter((c) => c.includes('cancel') || c.includes('interrupt')),
    ['/api/jobs/' + ctx.job + '/cancel'],
  )
  assert.equal(ctx.prompts.length, 2)
  const third = fresh()
  ctx.mode = 'error'
  await assert.rejects(comfyVideo({ ...base, localRun: third }, signal), /中断/)
  ctx.mode = 'cancel-gone'
  assert.equal((await localVideoStatus({ id: third.id, action: 'cancel' })).state, 'cancelled')
})

test('取消时断线或服务错误保留本机回执，稍后可取回原片且不重新提交', async (t) => {
  const ctx = mock(t)
  const localRun = fresh()
  const { id } = localRun
  ctx.mode = 'error'
  await assert.rejects(comfyVideo({ ...base, localRun }, signal), /中断/)
  const original = receipt(id)
  for (const status of [0, 503, 500, 403]) {
    ctx.cancelStatus = status
    const result = await localVideoStatus({ id, action: 'cancel' })
    assert.equal(result.state, 'unknown')
    assert.match(result.detail, /未能确认/)
    assert.deepEqual(receipt(id), original)
  }
  ctx.mode = 'done'
  assert.equal((await localVideoStatus({ id, action: 'fetch' })).video, output)
  assert.equal(ctx.prompts.length, 1)
})

test('取消返回 404 时原任务仍在队列则保留，若已生成则直接找回', async (t) => {
  const ctx = mock(t)
  const localRun = fresh()
  const { id } = localRun
  ctx.mode = 'error'
  await assert.rejects(comfyVideo({ ...base, localRun }, signal), /中断/)
  ctx.cancelStatus = 404
  const original = receipt(id)
  for (const mode of ['error', 'invalid-queue']) {
    ctx.mode = mode
    assert.equal((await localVideoStatus({ id, action: 'cancel' })).state, 'unknown')
    assert.deepEqual(receipt(id), original)
  }
  ctx.mode = 'queued'
  assert.equal((await localVideoStatus({ id, action: 'cancel' })).state, 'unknown')
  assert.equal((await localVideoStatus({ id })).state, 'pending')
  ctx.mode = 'done-after-queue'
  const result = await localVideoStatus({ id, action: 'cancel' })
  assert.equal(result.state, 'done')
  assert.equal(result.cached, true)
  assert.equal((await localVideoStatus({ id, action: 'fetch' })).video, output)
  assert.equal(ctx.prompts.length, 1)
})

test('取消请求失败不会停止仍在渲染的本机任务，提交编号变化后不能取消新编号', async () => {
  const localRun = fresh()
  const { id } = localRun
  const transport = {
    async cancel() {
      throw Error('timeout')
    },
    async inspect() {
      return 'pending' as const
    },
  }
  const result = await runLocalVideo(
    { ...base, localRun },
    signal,
    transport,
    async (controller, _, observer) => {
      observer.before(8188, randomUUID(), {})
      const request = { id, action: 'cancel' }
      const actual = randomUUID()
      const early = await queryLocalVideo(request, signal, {
        ...transport,
        async cancel() {
          observer.accepted(actual)
        },
      })
      assert.equal(early.state, 'unknown')
      assert.equal(receipt(id).remote.job, actual)
      assert.equal((await queryLocalVideo(request, signal, transport)).state, 'unknown')
      assert.equal(receipt(id).state, 'pending')
      assert.equal(controller.aborted, false)
      return mp4
    },
  )
  assert.equal(result, output)
  assert.equal(receipt(id).state, 'done')
})

test('取消和历史查询同时返回时，迟到的响应不会覆盖已完成或已取消的回执', async (t) => {
  const ctx = mock(t)
  for (const winner of ['done', 'cancelled']) {
    const localRun = fresh()
    const { id } = localRun
    ctx.mode = 'error'
    await assert.rejects(comfyVideo({ ...base, localRun }, signal), /中断/)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const delayed = {
      async cancel() {
        await gate
        throw Error('late timeout')
      },
      async inspect() {
        await gate
        throw new RenderFailure('stale failure')
      },
    }
    const late = queryLocalVideo({ id, action: 'fetch' }, signal, delayed)
    const staleCancel = queryLocalVideo({ id, action: 'cancel' }, signal, delayed)
    const slowStatus = queryLocalVideo({ id }, signal, {
      ...delayed,
      async inspect() {
        await gate
        return 'pending'
      },
    })
    if (winner === 'done') {
      ctx.mode = 'done'
      assert.equal((await localVideoStatus({ id, action: 'fetch' })).video, output)
    } else {
      assert.equal((await localVideoStatus({ id, action: 'cancel' })).state, 'cancelled')
    }
    release()
    assert.equal((await late).state, winner)
    assert.equal((await staleCancel).state, winner)
    assert.equal((await slowStatus).state, winner)
    assert.equal(receipt(id).state, winner)
    assert.equal((await late).video, winner === 'done' ? output : undefined)
  }
})

test('S2V stores only fingerprints for voice controls and records the applied LoRA in its workflow', async (t) => {
  const ctx = mock(t)
  const localRun = fresh()
  const wav = Buffer.alloc(44 + 16000 * 2 * base.seconds)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  const shot = {
    ...base,
    localRun,
    model: wanSoundModel.id,
    s2v: { speech: wav.toString('base64'), speechStrength: 0.3 },
  }
  assert.equal(await comfyVideo(shot, signal), output)
  const { recipe } = receipt(localRun.id)
  assert.equal(recipe.inputs.speech, createHash('sha256').update(wav).digest('hex'))
  assert.equal(recipe.workflow['22'].inputs.strength_model, 0.3)
  assert.equal(recipe.workflow['22'].inputs.lora_name, soundFiles.speechDelta)
  assert.equal(recipe.workflow['9'].inputs.seed, localRun.seed)
  assert.deepEqual(recipe.workflow, ctx.prompts[0].prompt)
  await assert.rejects(comfyVideo({ ...shot, s2v: { ...shot.s2v, speechStrength: 0 } }, signal), /绑定/)
  assert.equal(ctx.prompts.length, 1)
})

test('invalid IDs, seeds, cross-provider runs and unknown status actions fail before any network work', async (t) => {
  const ctx = mock(t)
  for (const localRun of [
    { id: '../../a', seed: 1 },
    { ...fresh(), seed: -1 },
    { ...fresh(), seed: 0.1 },
    { ...fresh(), seed: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    await assert.rejects(comfyVideo({ ...base, localRun }, signal), /种子|编号/)
  }
  await assert.rejects(localVideoStatus({ id: fresh().id, action: 'delete' }), /未知/)
  await assert.rejects(
    generateVideo('测试', [], '9:16', 3, {}, signal, { provider: 'gemini', localRun: fresh() }),
    /ComfyUI/,
  )
  assert.equal(ctx.calls.length, 0)
})
