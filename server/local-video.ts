import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { studioHome } from './component-root.ts'
import { renderLocal } from './local-render.ts'
import { wanModel } from '../src/media.ts'
import type { SoundInput } from './wan-input.ts'

export type VideoInput = {
  model?: string
  lightx2v?: boolean
  prompt: string
  ratio: string
  seconds: number
  resolution?: string
  frame?: { mime_type: string; data: string }
  endFrame?: { mime_type: string; data: string }
  lowNoiseStrength?: number
  s2v?: SoundInput
  h3Speech?: string
  localRun?: unknown
  // For local CLI experiments. Never copied from HTTP request data.
  requireOptimizedSound?: boolean
}

type Port = 8188 | 8000 | 8191
type Remote = { port: Port; token: string; job: string }
export type Environment = {
  comfy: string
  torch?: string
  python?: string
  gpu?: string
  soundOptimized?: boolean
}
export type Observer = {
  before: (port: Port, token: string, workflow: object, environment?: Environment) => void
  accepted: (job: string) => void
}
export type Transport = {
  inspect: (remote: Remote, signal: AbortSignal) => Promise<Buffer | 'pending' | 'unknown'>
  // The remote job may already have produced a recoverable video.
  cancel: (remote: Remote) => Promise<void | Buffer>
}
// Only explicit workflow rejections and ComfyUI history errors are final.
// A lost HTTP response or a deadline is never proof that generation failed.
export class RenderFailure extends Error {}

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export function describeLocalVideo(input: VideoInput, seed: number) {
  const inputs: Record<string, string> = {}
  for (const [key, data] of Object.entries({
    frame: input.frame?.data,
    endFrame: input.endFrame?.data,
    speech: input.h3Speech ?? input.s2v?.speech,
    pose: input.s2v?.pose,
    motion: input.s2v?.motion,
  }))
    if (data) inputs[key] = sha(Buffer.from(data, 'base64'))
  // Whitelist fields. Never persist the request, inline media, config or CLI args.
  const recipe = {
    seed,
    model: input.model || wanModel.id,
    prompt: input.prompt,
    seconds: input.seconds,
    ratio: input.ratio,
    resolution: input.resolution || '480p',
    lightx2v: !!input.lightx2v,
    lowNoiseStrength: input.lowNoiseStrength ?? (input.lightx2v ? 1 : undefined),
    speechStrength: input.s2v?.speechStrength ?? 0,
    poseStrength: input.s2v?.poseStrength ?? 0,
    frameType: input.frame?.mime_type,
    endFrameType: input.endFrame?.mime_type,
    inputs,
  }
  return { ...recipe, fingerprint: sha(JSON.stringify(recipe)) }
}
function graphHash(workflow: object) {
  return sha(
    JSON.stringify(workflow, (key, value) => {
      // Ignore volatile upload/output names, but preserve prompt text verbatim.
      if (typeof value === 'string' && ['image', 'audio', 'filename_prefix'].includes(key))
        return value.replace(/^(muxu[_/])[0-9a-f-]{36}/i, '$1<input>')
      return value
    }),
  )
}

type State = 'pending' | 'unknown' | 'failed' | 'done' | 'cancelled'
type Run = {
  id: string
  state: State
  detail: string
  recipe: ReturnType<typeof describeLocalVideo> & {
    workflow?: object
    workflowHash?: string
    environment?: Environment
    outputHash?: string
    submittedAt?: string
    completedAt?: string
  }
  remote?: Remote
  acknowledged?: boolean
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
function checkedId(id: unknown) {
  if (typeof id !== 'string' || !uuid.test(id)) throw Error('本机视频任务编号无效。')
  return id.toLowerCase()
}
const directory = () =>
  join(studioHome || join(process.env.LOCALAPPDATA || homedir(), 'MuxuStudio'), 'local-video-jobs')
const path = (id: string, ext = '.json') => join(directory(), id + ext)
function read(id: string): Run | undefined {
  try {
    const run: Run = JSON.parse(readFileSync(path(id), 'utf8'))
    const remote = run.remote
    if (
      run.id !== id ||
      !run.recipe?.fingerprint ||
      (remote &&
        (![8188, 8000, 8191].includes(remote.port) || !uuid.test(remote.job) || !uuid.test(remote.token)))
    )
      throw Error()
    return run
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw Error('本机视频记录无法读取。为避免重复提交，已暂停此镜。')
  }
}
function write(file: string, data: Buffer | string, create = false) {
  const target = create ? file : file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(target, data, { flag: 'wx', flush: true, mode: 0o600 })
    if (!create) {
      // Windows scanners may momentarily hold the newly flushed file. Never
      // unlink the old receipt or repeat the exclusive task reservation.
      for (let attempt = 0; ; attempt++) {
        try {
          renameSync(target, file)
          break
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (
            process.platform !== 'win32' ||
            !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '') ||
            attempt >= 3
          )
            throw error
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (1 << attempt))
        }
      }
    }
  } catch (cause) {
    if (!create && existsSync(target)) {
      try {
        unlinkSync(target)
      } catch {
        /* Preserve the original I/O error. */
      }
    }
    throw Error('本机视频记录写入失败，请检查磁盘空间并查询已有任务。', { cause })
  }
}
function save(run: Run) {
  write(path(run.id), JSON.stringify(run))
}
function finish(run: Run, bytes: Buffer) {
  write(path(run.id, '.mp4'), bytes)
  run.recipe.outputHash = sha(bytes)
  run.recipe.completedAt = new Date().toISOString()
  run.state = 'done'
  run.detail = '生成完成，可取回视频。'
  save(run)
}
const url = (bytes: Buffer) => 'data:video/mp4;base64,' + bytes.toString('base64')
const active = new Map<string, { controller: AbortController; result: Promise<string> }>()
const uncertain = '暂时无法确认本机任务状态，请稍后查询，未重复提交。'
function settled(run: Run) {
  return (
    run.state === 'failed' ||
    run.state === 'cancelled' ||
    run.acknowledged ||
    (run.state === 'done' && existsSync(path(run.id, '.mp4')))
  )
}
function response(run: Run, fetch = false) {
  const cached = run.state === 'done' && existsSync(path(run.id, '.mp4'))
  let video: string | undefined
  if (cached && fetch) {
    const bytes = readFileSync(path(run.id, '.mp4'))
    if (sha(bytes) !== run.recipe.outputHash) throw Error('缓存视频不完整，请保留原任务记录。')
    video = url(bytes)
  }
  return {
    id: run.id,
    state: run.state,
    detail: run.detail,
    recipe: run.recipe,
    cached,
    video,
    promptId: run.remote?.job,
    port: run.remote?.port,
  }
}
export async function queryLocalVideo(
  request: { id?: unknown; action?: unknown },
  signal: AbortSignal,
  transport: Transport,
) {
  const id = checkedId(request.id)
  const action = request.action ?? 'status'
  if (action !== 'status' && action !== 'fetch' && action !== 'cancel' && action !== 'ack')
    throw Error('未知本机视频任务操作。')
  let run = read(id)
  if (!run)
    return { id, state: 'missing' as const, detail: '未找到本机视频任务。', cached: false, video: undefined }
  if (run.state === 'done' && action === 'ack') {
    // Keep the receipt as an idempotency key after the project owns the bytes.
    run.acknowledged = true
    run.detail = '视频已保存到工程，本机缓存已释放。'
    save(run)
    const file = path(id, '.mp4')
    if (existsSync(file)) unlinkSync(file)
  }
  if (settled(run)) return response(run, action === 'fetch')
  if (action === 'ack') throw Error('本机视频尚未保存，无法释放缓存。')
  const running = active.get(id)
  if (action === 'cancel') {
    if (run.state === 'done') return response(run)
    if (run.remote) {
      const remote = run.remote
      const result = await transport.cancel(remote).catch(() => 'unknown' as const)
      // Both completion and receipt of the final prompt ID can race the POST.
      run = read(id)!
      if (settled(run) || run.state === 'done') return response(run)
      if (result === 'unknown' || run.remote?.job !== remote.job) {
        return response({
          ...run,
          state: 'unknown',
          detail: '未能确认原任务已取消。已保留任务记录，请稍后查询或重试取消。',
        })
      }
      if (Buffer.isBuffer(result)) {
        finish(run, result)
        running?.controller.abort()
        return response(run)
      }
    }
    run.state = 'cancelled'
    run.detail = '本机任务已取消。'
    save(run)
    running?.controller.abort()
    return response(run)
  }
  if (running) return response(run)
  if (!run.remote)
    return response({ ...run, state: 'unknown', detail: '提交前中断，未找到对应的本机队列编号。' })
  const result = await transport
    .inspect(run.remote, AbortSignal.any([signal, AbortSignal.timeout(30_000)]))
    .catch((err) => {
      signal.throwIfAborted()
      return err instanceof RenderFailure ? err : ('unknown' as const)
    })
  // A late poll (including a failed history read) cannot replace a newer
  // completion, cancellation or acknowledgement from a concurrent request.
  run = read(id)!
  if (settled(run)) return response(run, action === 'fetch')
  if (Buffer.isBuffer(result)) {
    finish(run, result)
    return response(run, action === 'fetch')
  }
  if (result instanceof RenderFailure) {
    run.state = 'failed'
    run.detail = result.message
    save(run)
  } else {
    run.state = result
    run.detail = result === 'pending' ? '本机任务仍在排队或渲染。' : uncertain
  }
  return response(run)
}

export async function runLocalVideo(
  input: VideoInput,
  signal: AbortSignal,
  transport: Transport,
  start: (signal: AbortSignal, seed: number, observer: Observer) => Promise<Buffer>,
) {
  signal.throwIfAborted()
  const data = input.localRun as { id?: unknown; seed?: unknown } | undefined
  const id = checkedId(data?.id)
  const seed = data?.seed
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0)
    throw Error('本机视频种子必须是非负安全整数。')
  const recipe = describeLocalVideo(input, seed)
  const previous = read(id)
  if (previous) {
    if (previous.recipe.fingerprint !== recipe.fingerprint)
      throw Error('本机视频任务编号已绑定其他输入或种子，请新建任务。')
    const running = active.get(id)
    if (running) return running.result
    const snapshot = await queryLocalVideo({ id, action: 'fetch' }, signal, transport)
    if (snapshot.video) return snapshot.video
    throw Error(snapshot.detail)
  }

  // Reserve before entering the GPU queue. An exclusive create also prevents
  // another desktop process from submitting the same task concurrently.
  const run: Run = { id, recipe, state: 'pending', detail: '等待本机渲染。' }
  mkdirSync(directory(), { recursive: true })
  write(path(id), JSON.stringify(run), true)
  const controller = new AbortController()
  const observer: Observer = {
    before(port, token, workflow, environment) {
      controller.signal.throwIfAborted()
      run.remote = { port, job: token, token }
      run.detail = '正在提交本机任务。'
      Object.assign(run.recipe, {
        workflow,
        environment,
        workflowHash: graphHash(workflow),
        submittedAt: new Date().toISOString(),
      })
      save(run)
    },
    accepted(job) {
      controller.signal.throwIfAborted()
      run.remote!.job = job
      run.detail = '本机任务已提交。'
      save(run)
    },
  }
  // The HTTP signal is intentionally detached. Only an explicit stop cancels
  // a submitted render. A timeout leaves the remote job available for lookup.
  const result = renderLocal(controller.signal, () => start(controller.signal, seed, observer))
    .then((bytes) => {
      controller.signal.throwIfAborted()
      finish(run, bytes)
      return url(bytes)
    })
    .catch((err) => {
      if (!controller.signal.aborted) {
        run.state = run.remote && !(err instanceof RenderFailure) ? 'unknown' : 'failed'
        run.detail =
          run.state === 'unknown' ? uncertain : err instanceof Error ? err.message : '本机视频生成失败。'
        save(run)
      }
      throw err
    })
    .finally(() => active.delete(id))
  active.set(id, { controller, result })
  return result
}
