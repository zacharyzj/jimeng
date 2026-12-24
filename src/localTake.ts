import { api } from './api.ts'
import type { Shot, Project } from './types.ts'
import { shotTimeline } from './shotTimeline.ts'
import { h3Model, wan14Model, wanSoundModel, wanModel } from './media.ts'
import { voiceStages } from './voiceDirection.ts'
import { hasVisibleSpeech } from './wanSound.ts'

type Recipe = {
  fingerprint: string
  workflowHash: string
  inputs: Record<string, string>
  workflow?: unknown
}
export type RenderRun = {
  id: string
  seed: number
  model: string
  resolution: string
  prompt: string
  created: number
  attempt: 0 | 1
  parent?: string
  reason?: string
  inputKey: string
  sourceTake?: string
  vision: boolean
  director: string
  autoTiming: boolean
  recipe?: Recipe
  performance: ReturnType<typeof shotTimeline>
  dialogue: string
  voice?: string
  voiceVersion?: string
  dryHash?: string
  voiceDirection?: string
  intonation?: string
  expectation?: string
  ratio: string
  seconds: number
  h3Audio?: boolean
  h3Continued?: boolean
  motionFrames?: 5 | 13
  voiceTurns?: { name: string; voice: string; voiceVersion?: string }[]
  controls?: Shot['videoS2V']
  lightx2v?: boolean
  end?: boolean
  cue?: string
  direction?: Shot['direction']
}
export type TakeRecord = {
  id: string
  created: number
  seed: number
  state: Shot['takeState']
  reason?: string
  model: string
}
export type Receipt = {
  id: string
  state: 'missing' | 'pending' | 'done' | 'failed' | 'unknown' | 'cancelled'
  detail: string
  recipe?: Recipe
  video?: string
}
export const receipt = (
  id: string,
  action: 'status' | 'cancel' | 'fetch' | 'ack' = 'status',
  signal?: AbortSignal,
) => api<Receipt>('local-video-status', { id, action }, signal ?? AbortSignal.timeout(15000))
const cache = new WeakMap<Blob, Promise<string>>()
async function hash(data: ArrayBuffer) {
  const bytes = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('')
}
export function blobKey(b?: Blob) {
  if (!b) return
  if (!cache.has(b)) cache.set(b, b.arrayBuffer().then(hash))
  return cache.get(b)!
}
export async function shotKey(p: Project, s: Shot) {
  const {
    scene,
    dialogue,
    description,
    expectation,
    voiceDirection,
    intonation,
    seconds,
    characters,
    camera,
    firstFrame,
    wanEndFrame,
    s2v,
    dubbing,
    videoPrompt,
  } = s
  return hash(
    new TextEncoder().encode(
      JSON.stringify([
        p.ratio,
        scene,
        dialogue,
        description,
        expectation,
        voiceDirection,
        intonation,
        seconds,
        characters,
        camera,
        firstFrame,
        wanEndFrame,
        videoPrompt,
        s2v,
        await blobKey(s2v?.pose),
        await blobKey(dubbing?.audio),
        dubbing?.voiceVersion,
        s.cues?.filter((c) => c.source === 'plan') ?? [],
      ]),
    ).buffer,
  )
}
export function newSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0]
}
export function snapshot(s: Shot): Partial<Shot> {
  const {
    video,
    videoSource,
    videoOutdated,
    videoReceipt,
    videoS2V,
    videoWanCue,
    videoWanEnd,
    videoLightx2v,
    renderRun,
    takeState,
    quality,
    timing,
    processed,
    synced,
    lipSync,
    mouth,
    sourceTake,
    direction,
    dubbing,
    cues,
    ambience,
  } = s
  return {
    video,
    videoSource,
    videoOutdated,
    videoReceipt,
    videoS2V,
    videoWanCue,
    videoWanEnd,
    videoLightx2v,
    renderRun,
    takeState,
    quality,
    timing,
    processed,
    synced,
    lipSync,
    mouth,
    sourceTake,
    direction,
    dubbing,
    cues,
    ambience,
  }
}
export function assess(s: Shot, vision: boolean): Shot['takeState'] {
  const review = s.quality?.review
  if (review?.verdict === 'reject' || s.timing?.state === 'rejected') return 'rejected'
  if (
    !s.quality?.samples ||
    s.quality.warnings.length ||
    review?.issues.length ||
    s.timing?.state === 'uncertain' ||
    s.timing?.state === 'waiting' ||
    review?.verdict === 'uncertain'
  )
    return 'uncertain'
  if (!vision || review?.verdict !== 'pass') return 'uncertain'
  return 'approved'
}
export function lipRepair(s: Shot) {
  if (s.autoTiming === false || s.timing?.state === 'corrected' || !voiceStages(s)) return
  if (s.timing?.state === 'rejected' && s.timing.mismatch) return s.timing.mismatch
  const r = s.quality?.review
  if (r?.verdict === 'reject' && r.issueKind === 'lip' && r.lip) return r.lip
}
export function reworkReason(s: Shot) {
  const r = s.quality?.review
  if (!s.renderRun || s.renderRun.attempt || s.takeState !== 'rejected') return
  const lip = lipRepair(s)
  if (lip) {
    const reason = {
      silent: '发声时缺少开口',
      missed: '漏说对白',
      pause: '停顿未闭口',
      tail: '尾音后仍张口',
      open: '尾音后仍张口',
      early: '开闭口时机不符',
      wrong: '说话人错误',
    }[lip.kind]
    return '口型返工 · ' + lip.start.toFixed(2) + '–' + lip.end.toFixed(2) + ' 秒 · ' + reason
  }
  if (r?.verdict !== 'reject') return
  if (r.issueKind === 'pose' && s.videoS2V?.pose) return '取消姿态约束，保留自然眨眼'
  if (r.issueKind === 'motion' && s.videoS2V?.motion) return '独立起镜，取消前镜动作接续'
  if (r.issueKind === 'action') return '强化单个动作的开始、受力与落点'
  if (r.issueKind === 'identity') return '保持人物五官、年龄和出入画连续'
  if (r.issueKind === 'pose') return '修正表情与姿态，保留符合剧情的自然眨眼'
}
export function acceptTake(original: Shot, candidate: Shot) {
  const run = candidate.renderRun!
  const record: TakeRecord = {
    id: run.id,
    created: run.created,
    seed: run.seed,
    model: run.model,
    state: candidate.takeState,
    reason: run.reason || candidate.quality?.review?.summary,
  }
  const takeHistory = [...(original.takeHistory ?? []).filter((t) => t.id !== run.id), record].slice(-20)
  const approved = original.takeState === 'approved' ? snapshot(original) : original.lastApproved
  // Old projects have no review verdict. Keep their existing real video available, too.
  const keep =
    !!original.video &&
    original.videoSource !== 'demo' &&
    candidate.takeState !== 'approved' &&
    (original.takeState === 'approved' ||
      !original.takeState ||
      (candidate.takeState === 'rejected' && original.takeState === 'uncertain'))
  if (keep) return { ...original, pendingRun: undefined, takeHistory, alternative: snapshot(candidate) }
  return {
    ...candidate,
    takeHistory,
    pendingRun: undefined,
    lastApproved: approved,
    alternative:
      original.video && original.videoSource !== 'demo' ? snapshot(original) : original.alternative,
  }
}
export function changeTake(shots: Shot[], pos: number, replacement: Shot) {
  const list = shots.slice()
  const before = list[pos]
  list[pos] = replacement
  const next = list[pos + 1]
  if (
    next?.sourceTake &&
    next.sourceTake === before.renderRun?.id &&
    next.sourceTake !== replacement.renderRun?.id
  )
    list[pos + 1] = { ...next, takeState: 'uncertain', videoOutdated: true }
  return list
}
export function plannedModel(s: Shot, allowH3 = false) {
  if (hasVisibleSpeech(s)) return wanSoundModel.id
  if (
    allowH3 &&
    !s.wanEndFrame &&
    !s.s2v?.pose &&
    s.s2v?.continuity !== 'previous' &&
    s.lightx2v === undefined &&
    (/奔跑|飞奔|疾驰|狂奔|追逐|驰骋|疾跑|gallop|sprint|chase/i.test(s.description) ||
      s.cues?.some((c) => c.kind === 'gallop'))
  )
    return h3Model.id
  if (
    s.wanEndFrame ||
    /奔跑|追逐|断裂|断绳|绷断|翻滚|腾空|撞击|急转|gallop|snaps?|collision/i.test(
      s.description + ' ' + s.expectation,
    )
  )
    return wan14Model.id
  return wanModel.id
}
export function parseCues(raw: unknown, seconds: number, source: 'plan' | 'observed') {
  if (!Array.isArray(raw)) return []
  const cues: NonNullable<Shot['cues']> = []
  for (const row of raw.slice(0, 32)) {
    if (
      !row ||
      !['snap', 'impact', 'creak', 'gallop', 'wake', 'turn'].includes(row.kind) ||
      !Number.isFinite(row.start) ||
      row.start < 0 ||
      row.start >= seconds
    )
      continue
    const end = Number.isFinite(row.end) && row.end > row.start && row.end <= seconds ? row.end : undefined
    cues.push({ kind: row.kind, start: row.start, end, source })
  }
  return cues.sort((a, b) => a.start - b.start)
}
