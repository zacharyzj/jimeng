import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import {
  sameVideoEndpoint,
  videoSettings,
  type CustomVideoSettings,
  type CustomVideoStatus,
  type CloudJob,
  type CloudPoll,
} from '../src/customVideo.ts'
import { readLimitedJson } from './custom-image-output.ts'
import { buildVideoRequest, parseVideoTask, submittedId, videoTaskUrl } from './video-protocol.ts'
import { downloadVideo, uploadVideoFrame, clearVideoDownload } from './video-output.ts'
import { modelFetch } from './model-transport.ts'
import { studioHome } from './component-root.ts'

export type CustomVideoConfig = { customVideo?: CustomVideoSettings; customVideoKey?: string }
type Input = Record<string, unknown>
export function updateVideoConfig<T extends CustomVideoConfig>(current: T, data: Input): T {
  if (!Object.hasOwn(data, 'customVideo')) {
    if ('customVideoKey' in data) throw Error('请先填写视频 API 设置。')
    return current
  }
  const next = { ...current }
  if (data.customVideo === null) {
    delete next.customVideo
    delete next.customVideoKey
    return next
  }
  const settings = videoSettings(data.customVideo)
  const key = data.customVideoKey
  if (key !== undefined && (typeof key !== 'string' || key.length > 2048 || /[^\x21-\x7e]/.test(key)))
    throw Error('请检查视频 API Key 中的空格或换行。')
  const previous = sameVideoEndpoint(current.customVideo, settings) ? current.customVideoKey : undefined
  next.customVideoKey = settings.noKey ? undefined : key === undefined ? previous : key || undefined
  next.customVideo = settings
  return next
}
export function customVideoStatus(config: CustomVideoConfig): CustomVideoStatus {
  const settings = config.customVideo
  const hasKey = !!config.customVideoKey
  const ready = !!(settings && (settings.noKey || hasKey))
  return {
    settings,
    hasKey,
    ready,
    model: settings?.model,
    detail: !settings
      ? '请配置视频 API 地址、协议和模型 ID。'
      : ready
        ? '已配置 · ' + new URL(settings.url).host
        : '请重新输入视频 API Key。',
  }
}

type RecordOnDisk = Omit<CloudJob, 'compatible'> & { endpoint: string }
const active = new Set<string>()
const hash = (...values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const endpoint = (s: CustomVideoSettings) => hash(s.url, s.protocol)
function home() {
  return studioHome || join(process.env.LOCALAPPDATA || homedir(), 'MuxuStudio')
}
function checkedId(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 192 || /[\x00-\x1f]/.test(value))
    throw Error('视频任务缺少有效的项目或镜头标识。')
  return value
}
// The previous clip receipt identifies the next paid take. A stale tab keeps
// referring to its old take even after another tab has saved the downloaded clip.
function slot(projectId: string, input: Input) {
  const shot = checkedId(input.shotId)
  const receipt = input.receipt === undefined ? '' : checkedId(input.receipt)
  return join(home(), 'video-jobs', hash(projectId), hash(shot, receipt) + '.json')
}
function readJob(file: string): RecordOnDisk | undefined {
  try {
    const job = JSON.parse(readFileSync(file, 'utf8')) as RecordOnDisk
    if (!job?.token || !job.endpoint || !job.shotId) throw Error()
    return job
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw Error('本机任务记录读取失败，已阻止提交。请核对原任务。')
  }
}
function persist(file: string, job: RecordOnDisk, create = false) {
  const path = create ? file : file + '.' + randomUUID() + '.tmp'
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(path, JSON.stringify(job), { flag: 'wx', mode: 0o600, flush: true })
    if (!create) renameSync(path, file)
  } catch {
    throw Error('无法保存本机视频任务记录，或其他窗口已提交。请检查存储并刷新任务，勿重复生成。')
  }
}
function visible(job: RecordOnDisk, settings: CustomVideoSettings | undefined, file: string): CloudJob {
  const { endpoint: id, ...rest } = job
  return {
    ...rest,
    state: job.state === 'submitting' && !active.has(file) ? 'unknown' : job.state,
    compatible: !!settings && endpoint(settings) === id,
  }
}
function pollTime(response: Response) {
  const value = response.headers.get('retry-after')?.trim()
  if (!value) return Date.now() + 3000
  const time = /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value)
  return Number.isFinite(time) ? Math.max(Date.now() + 1000, time) : Date.now() + 3000
}
const headers = (key: string): Record<string, string> => (key ? { Authorization: 'Bearer ' + key } : {})
const uncertain = '提交结果未知，已阻止自动重发。请在服务端核对后，在视频生成中补录任务 ID。'
const changed = '本机任务记录已变化，请重新打开生成窗口。'
function safeId(s: CustomVideoSettings, id: string, key: string) {
  videoTaskUrl(s, id)
  if (key && id.includes(key)) throw Error('视频任务 ID 异常。')
  return id
}
async function createJob(
  file: string,
  s: CustomVideoSettings,
  key: string,
  input: Input,
  signal: AbortSignal,
) {
  const { prompt, seconds, ratio, frame } = input
  if (
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    prompt.length > 100000 ||
    typeof ratio !== 'string' ||
    !['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(ratio) ||
    typeof seconds !== 'number' ||
    !Number.isInteger(seconds) ||
    seconds < 3 ||
    seconds > 15
  )
    throw Error('请检查视频提示词、画幅和时长，支持 3 至 15 秒的镜头。')
  if (JSON.stringify(videoSettings(input.settings)) !== JSON.stringify(s))
    throw Error('当前视频 API 配置已改变，请重新确认。')
  if (s.mode === 'text' && frame !== undefined) throw Error('文生视频不会发送首帧。')
  let image: string | undefined
  if (s.mode === 'image') {
    if (
      typeof frame !== 'string' ||
      frame.length > 24 * 1024 * 1024 ||
      !/^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(frame)
    )
      throw Error('需要有效的 PNG、JPEG 或 WebP 首帧。')
    image =
      s.protocol === 'evolink'
        ? await uploadVideoFrame(s, key, frame, AbortSignal.any([signal, AbortSignal.timeout(120000)]))
        : frame
  }
  const { url, body } = buildVideoRequest(s, prompt, ratio, seconds, image)
  const job: RecordOnDisk = {
    shotId: checkedId(input.shotId),
    token: randomUUID(),
    state: 'submitting',
    model: s.model,
    resolution: s.resolution,
    seconds: Math.max(4, seconds),
    endpoint: endpoint(s),
  }
  signal.throwIfAborted()
  // Exclusive durable reservation BEFORE the only billable POST. Never retry
  // it, even after a timeout, broken response, killed process or missing ID.
  persist(file, job, true)
  try {
    // Finish capturing the task ID even if the user stops waiting in WebView.
    const timeout = AbortSignal.timeout(120000)
    const response = await modelFetch(
      url,
      {
        method: 'POST',
        headers: { ...headers(key), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        credentials: 'omit',
      },
      timeout,
    )
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if ([400, 401, 403, 404, 405, 413, 415, 422, 429].includes(response.status)) {
        job.state = 'failed'
        persist(file, job)
        throw Error('视频服务拒绝提交（' + response.status + '）。请核对权限、模型及请求参数后再确认。')
      }
      throw Error()
    }
    const result = await readLimitedJson(response, timeout, 2 * 1024 * 1024, '视频')
    job.taskId = safeId(s, submittedId(result), key)
    job.state = 'pending'
    job.nextPoll = pollTime(response)
    persist(file, job)
    return visible(job, s, file)
  } catch (error) {
    if (job.state === 'failed') throw error
    if (job.taskId)
      throw Error('已获得任务 ID ' + job.taskId + '，本机记录更新失败。请保存此 ID 并补录，勿重复提交。')
    job.state = 'unknown'
    persist(file, job)
    throw Error(uncertain)
  }
}

async function poll(
  file: string,
  job: RecordOnDisk,
  s: CustomVideoSettings,
  key: string,
  signal: AbortSignal,
): Promise<CloudPoll> {
  if (!job.taskId || job.state === 'failed') throw Error('当前记录没有可查询的任务。')
  if (job.nextPoll && job.nextPoll > Date.now()) return { state: 'pending', nextPoll: job.nextPoll }
  const url = videoTaskUrl(s, job.taskId)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60000)])
  let response: Response
  try {
    response = await modelFetch(url, { method: 'GET', headers: headers(key), credentials: 'omit' }, deadline)
  } catch {
    signal.throwIfAborted()
    throw Error('视频进度查询中断，请稍后继续查询原任务。')
  }
  if (!response.ok) await response.body?.cancel().catch(() => {})
  if (response.status === 429 || response.status === 503) {
    job.nextPoll = pollTime(response)
    persist(file, job)
    return { state: 'pending', nextPoll: job.nextPoll }
  }
  if (!response.ok)
    throw Error('查询原视频任务失败（' + response.status + '），请检查原密钥、分组与任务有效期。')
  const result = parseVideoTask(s, await readLimitedJson(response, deadline, 2 * 1024 * 1024, '视频'))
  if (result.state === 'failed') {
    job.state = 'failed'
    persist(file, job)
    throw Error('视频服务报告任务失败或已取消，请核对后再发起新任务。')
  }
  if (result.state === 'pending') {
    job.nextPoll = pollTime(response)
    persist(file, job)
    return { state: 'pending', nextPoll: job.nextPoll }
  }
  const data = await downloadVideo(
    result.url,
    s.url,
    AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]),
    file,
  )
  clearVideoDownload(file)
  // Keep the receipt until IndexedDB has the finished video. If the response
  // was lost, the next invocation can download the same task again.
  job.state = 'delivered'
  persist(file, job)
  return { state: 'completed', data }
}

export async function videoTask(config: CustomVideoConfig, input: Input, signal: AbortSignal) {
  const s = config.customVideo
  const projectId = checkedId(input.projectId)
  if (input.action === 'list') {
    if (!Array.isArray(input.shots) || input.shots.length > 30000) throw Error('请检查视频任务范围。')
    const result: CloudJob[] = []
    for (const item of input.shots) {
      const file = slot(projectId, item)
      const job = readJob(file)
      if (job) result.push(visible(job, s, file))
    }
    return result
  }
  const file = slot(projectId, input)
  if (active.has(file)) throw Error('此镜头的任务正在处理，请稍后刷新，不会重复提交。')
  active.add(file)
  try {
    const job = readJob(file)
    if (input.action === 'submit' && job)
      throw Error('此镜头已有任务，已阻止重复提交，请重新打开生成窗口继续查询。')
    if (input.action !== 'submit' && (!job || job.token !== input.token)) throw Error(changed)
    if (input.action === 'release' && job && input.confirm === true) {
      clearVideoDownload(file)
      unlinkSync(file)
      return true
    }
    if (!s || (!s.noKey && !config.customVideoKey)) throw Error(customVideoStatus(config).detail)
    const key = config.customVideoKey || ''
    if (job && job.endpoint !== endpoint(s)) throw Error('请恢复提交时的视频 API 地址和协议，并使用原密钥。')
    if (input.action === 'attach' && job && !job.taskId && ['unknown', 'submitting'].includes(job.state)) {
      job.taskId = safeId(s, checkedId(input.taskId), key)
      job.state = 'pending'
      persist(file, job)
      return visible(job, s, file)
    }
    if (input.action === 'submit') return await createJob(file, s, key, input, signal)
    if (input.action === 'poll' && job) return await poll(file, job, s, key, signal)
    throw Error('未知的视频任务操作。')
  } finally {
    active.delete(file)
  }
}
