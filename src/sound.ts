import type { Shot } from './types.ts'
import { voiceLabels } from './voiceCatalog.ts'

export type SoundTool = 'speech' | 'sync' | 'music' | 'postprocess'
export type Effects = { deflicker: boolean; interpolate: boolean; upscale: boolean }
export type SoundStatus = Record<SoundTool, { ready: boolean; detail: string }> & {
  postprocess: Effects
  clone?: { ready: boolean; detail: string }
  kokoro?: { ready: boolean; detail: string }
  latentsync?: { ready: boolean; detail: string; segmented?: boolean }
}
export type PostVideo<T = Blob> = {
  video: T
  width: number
  height: number
  fps: number
  seconds: number
}
export type ProcessedShot = Effects & PostVideo

// Processing order is stored with each sync. Neither stage may take its own
// previous output, even when switching models or retrying an existing shot.
export const postInput = (s: Shot) => (s.lipSync?.afterPost ? s.video : s.synced || s.video)
export const playable = (s: Shot) =>
  (s.lipSync?.afterPost && s.synced) || s.processed?.video || s.synced || s.video

export const cleanEnhancement = (s: Shot) => (s.synced && !s.lipSync?.afterPost ? undefined : s.processed)

export function changePost(s: Shot, processed?: ProcessedShot): Partial<Shot> {
  return s.lipSync?.afterPost ? { processed, synced: undefined, lipSync: undefined } : { processed }
}

export function removeLipSync(s: Shot): Partial<Shot> {
  return { synced: undefined, lipSync: undefined, processed: cleanEnhancement(s) }
}

export function postSummary(post: ProcessedShot) {
  return [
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
  return /^[^：:\n]{0,14}(旁白|画外音|画外声|\bV\.?O\.?|\bO\.?S\.?)[）)】\] ]*[：:]/i.test(dialogue.trim())
}
export type Soundtrack = { prompt: string; volume: number; audio: Blob }
export function startAt(shots: { seconds: number }[], pos: number) {
  return shots.slice(0, pos).reduce((s, item) => s + item.seconds, 0)
}
export type SubtitleEdit = { text?: string; start?: number; end?: number }
export type Subtitles = { enabled: boolean; shots: Record<string, SubtitleEdit> }
