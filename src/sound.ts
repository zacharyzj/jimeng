import type { Shot } from './types.ts'
import { voiceLabels } from './voiceCatalog.ts'
import { clipDuration, type SubtitleCue } from './subtitles.ts'

export type SoundTool = 'speech' | 'sync' | 'music' | 'postprocess'
export type Effects = {
  deflicker: boolean
  interpolate: boolean
  upscale: boolean
  restoreFaces?: boolean
  faceStrength?: number
}
export type FaceReport = { tracks: number; frames: number; faces: number; skipped: number }
export type SoundStatus = Record<SoundTool, { ready: boolean; detail: string }> & {
  postprocess: Effects
  clone?: { ready: boolean; detail: string }
  instructed?: { ready: boolean; detail: string }
  design?: { ready: boolean; detail: string }
  align?: { ready: boolean; detail: string }
  kokoro?: { ready: boolean; detail: string }
  timing?: { ready: boolean; detail: string }
  latentsync?: { ready: boolean; detail: string; segmented?: boolean }
}
export type PostVideo<T = Blob> = {
  video: T
  width: number
  height: number
  fps: number
  seconds: number
  faceReport?: FaceReport
}
export type ProcessedShot = Effects & PostVideo

export function faceStrength(settings?: Effects) {
  const strength = settings?.faceStrength
  return typeof strength === 'number' && strength >= 0.1 && strength <= 1 ? strength : 0.6
}

// Never forward a previous video or a face report as processing parameters.
// Older local tools accept only the original three fields.
export function postSettings(source?: Effects): Effects {
  return {
    deflicker: !!source?.deflicker,
    interpolate: !!source?.interpolate,
    upscale: !!source?.upscale,
    ...(source?.restoreFaces ? { restoreFaces: true, faceStrength: faceStrength(source) } : {}),
  }
}

export function syncEnhancement(post: ProcessedShot | undefined, settings: Effects) {
  if (!post?.interpolate || !post.upscale || !!post.deflicker !== !!settings.deflicker) return
  if (!!post.restoreFaces !== !!settings.restoreFaces) return
  if (settings.restoreFaces && faceStrength(post) !== faceStrength(settings)) return
  return post
}

export function skippedFaceRepair(report?: FaceReport) {
  return !!report && (!report.tracks || !report.frames || !report.faces)
}

export function faceSummary(report: FaceReport) {
  const repaired = skippedFaceRepair(report)
    ? 'KEEP 未找到可修复的人脸，保留原有面部画面。'
    : `KEEP 修复了 ${report.tracks} 条人脸轨迹，涉及原片 ${report.frames} 帧，共修复 ${report.faces} 处人脸。`
  return repaired + (report.skipped ? `跳过 ${report.skipped} 处。` : '')
}

// Processing order is stored with each sync. Neither stage may take its own
// previous output, even when switching models or retrying an existing shot.
export const postInput = (s: Shot) => (s.lipSync?.afterPost ? s.video : s.synced || s.video)
export const timingInput = (s: Shot) =>
  (s.lipSync?.afterPost && s.synced) || s.processed?.video || s.synced || s.video
export const playable = (s: Shot) =>
  (s.dubbing && !s.dubbing.narration && s.timing?.state === 'corrected' && s.timing.video) || timingInput(s)

export type TimingScore = { score: number; best: number; lagMs: number; frames: number }
export type MouthMismatch = {
  kind: 'silent' | 'pause' | 'tail' | 'early'
  start: number
  end: number
  detail: string
}
export type TimingReport<T = Blob> = {
  state: 'waiting' | 'skipped' | 'aligned' | 'corrected' | 'uncertain' | 'rejected'
  detail: string
  mismatch?: MouthMismatch
  segments?: { start: number; end: number; before: TimingScore; after?: TimingScore }[]
  audit?: import('./directorReview.ts').Audit
  embeddedSpeech?: boolean
  video?: T
}

export const cleanEnhancement = (s: Shot) => (s.synced && !s.lipSync?.afterPost ? undefined : s.processed)

export function changePost(s: Shot, processed?: ProcessedShot): Partial<Shot> {
  return s.lipSync?.afterPost
    ? { processed, synced: undefined, lipSync: undefined, timing: undefined }
    : { processed, timing: undefined }
}

export function removeLipSync(s: Shot): Partial<Shot> {
  return { synced: undefined, lipSync: undefined, processed: cleanEnhancement(s), timing: undefined }
}

export function postSummary(post: ProcessedShot) {
  return [
    post.restoreFaces &&
      (skippedFaceRepair(post.faceReport)
        ? 'KEEP 未修复人脸'
        : `KEEP 人脸修复 ${Math.round(faceStrength(post) * 100)}%`),
    post.deflicker && '减闪',
    post.interpolate && '2× 补帧',
    post.upscale && '2× 超分',
    post.width + '×' + post.height,
    +post.fps.toFixed(2) + ' fps',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function exportProfile(shots: Shot[]) {
  let size = 1280
  let fps = 24
  for (const { processed } of shots) {
    if (!processed) continue
    size = Math.max(size, processed.width, processed.height)
    fps = Math.max(fps, processed.fps)
  }
  return { size, fps }
}
export const voices = voiceLabels
export type Dubbing = {
  performance?: {
    before: number
    recorded: number
    lines: {
      name: string
      text: string
      instruct?: string
      start: number
      end: number
      offscreen: boolean
      recording?: {
        id: string
        instruct: string
        index: number
        count: number
        start: number
        end: number
        method: 'words' | 'pause' | 'single'
        retry?: boolean
      }
    }[]
  }
  source?: import('./shotTimeline.ts').VoiceSource
  timeline?: import('./shotTimeline.ts').SpeechCue[]
  upload?: Blob
  instructed?: boolean
  delivery?: import('./performance.ts').DeliveryChoice
  deliveryNote?: string
  dry?: Blob
  text: string
  voice: string
  narration: boolean
  audio: Blob
  voiceVersion?: string
  manualVoice?: boolean
  dialogue?: { source: string; turns: import('./voiceTurns.ts').TimedLine[] }
}
export type Mouth = { x: number; y: number; width: number }
export type LipSegment = { name: string; start: number; end: number; mouth: Mouth }

type LipSync = NonNullable<Shot['lipSync']>
export const lipModels = { musetalk: 'MuseTalk 1.5', latentsync: 'LatentSync 1.6' }

export function lipDraft(saved?: LipSync) {
  return {
    model: saved?.model ?? 'latentsync',
    start: String(saved?.start ?? ''),
    end: String(saved?.end ?? ''),
    offsetMs: String(saved?.offsetMs ?? 0),
  }
}

// Empty fields mean full-shot sync. Incomplete edits must not silently change
// the processing range or overwrite the last successful result.
export function lipSettings(
  draft: ReturnType<typeof lipDraft>,
  seconds: number,
): { value: LipSync; error?: string } {
  const value: LipSync = { model: draft.model }
  if (draft.start || draft.end) {
    const start = Number(draft.start)
    const end = Number(draft.end)
    if (!draft.start || !draft.end || !(0 <= start && start < end && end <= seconds))
      return { value, error: '请同时填写起止时间，开始须早于结束，且都在本镜内。留空可处理全镜。' }
    Object.assign(value, { start, end })
  }
  const offset = Number(draft.offsetMs)
  if (!Number.isInteger(offset) || Math.abs(offset) > 300)
    return { value, error: '口型偏移须为 -300 到 300 之间的整数毫秒。' }
  if (offset) value.offsetMs = offset
  return { value }
}

export function lipSummary({ start, end, offsetMs, segments }: Partial<LipSync>) {
  const window = segments?.length
    ? `分段同步 · ${segments.length} 段`
    : start !== undefined && end !== undefined
      ? `${start}–${end} 秒`
      : '全镜'
  return offsetMs ? window + ' · ' + (offsetMs > 0 ? '+' : '') + offsetMs + ' 毫秒' : window
}

// Keep a selected speaker fixed when widening the mask near a frame edge.
export function mouthWidthLimit(x: number) {
  return Math.min(0.45, Math.floor(Math.min(x, 1 - x) * 2000) / 1000)
}

export function locateMouth(x: number, y: number, width = 0.08): Mouth | undefined {
  const max = mouthWidthLimit(x)
  if (!(max >= 0.01 && y > 0 && y < 1 && Number.isFinite(width))) return
  return { x, y, width: Math.min(max, Math.max(0.01, width)) }
}

export function offscreen(dialogue: string) {
  return /^[^：:\n]{0,32}(旁白|内心(?:独白|音|声|活动)|心声|心理活动|画外[音声]?|\bV\.?O\.?|\bO\.?S\.?)[^：:\n]{0,24}[：:]/i.test(
    dialogue.trim(),
  )
}
export type Soundtrack = { prompt: string; volume: number; audio: Blob; primary?: boolean }
export function startAt(shots: Parameters<typeof clipDuration>[0][], pos: number) {
  let offset = 0
  for (const item of shots.slice(0, pos)) offset += clipDuration(item)
  return offset
}
export type SubtitleEdit = { text?: string; start?: number; end?: number; cues?: SubtitleCue[] }
export type Subtitles = { enabled: boolean; shots: Record<string, SubtitleEdit> }
