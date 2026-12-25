import { api } from './api.ts'
import { auditSync } from './directorReview.ts'
import { identifySpeakers, resolveSpeakers } from './faceMatch.ts'
import { readDataURL } from './importFiles.ts'
import { postSettings, type Effects, type Mouth, type PostVideo, type ProcessedShot } from './sound.ts'
import type { Episode, Project, Shot } from './types.ts'
import { inspectVideo } from './videoQuality.ts'
import { canReview } from './videoReview.ts'
import type { TimedLine } from './voiceTurns.ts'

// Strip MediaRecorder's optional codec parameter for the local render endpoint.
function asVideoData(clip: Blob) {
  return readDataURL(clip.slice(0, clip.size, clip.type.split(';')[0]))
}

export async function decodeMedia(url: string, kind: 'audio' | 'video', signal: AbortSignal) {
  if (!url?.startsWith(kind === 'video' ? 'data:video/mp4;base64,' : 'data:audio/wav;base64,'))
    throw Error('未收到有效的媒体文件。')
  const blob = await (await fetch(url, { signal })).blob()
  signal.throwIfAborted()
  if (!blob.size) throw Error('收到的媒体文件为空。')
  return blob
}

export async function processVideo(
  input: Blob,
  settings: Effects,
  signal: AbortSignal,
): Promise<ProcessedShot> {
  const params = postSettings(settings)
  const data = { kind: 'postprocess', ...params, video: await asVideoData(input) }
  const { video, width, height, fps, seconds, faceReport } = await api<PostVideo<string>>(
    'sound',
    data,
    signal,
  )
  if (![width, height, fps, seconds].every((n) => Number.isFinite(n) && n > 0))
    throw Error('未收到有效的后期视频参数。')
  return {
    ...params,
    video: await decodeMedia(video, 'video', signal),
    width,
    height,
    fps,
    seconds,
    ...(params.restoreFaces && faceReport ? { faceReport } : {}),
  }
}

export async function matchVoices(project: Project, shot: Shot, turns: TimedLine[], signal: AbortSignal) {
  const names = [...new Set(turns.filter((t) => !t.offscreen && t.name).map((t) => t.name))]
  const selection = await identifySpeakers(project, shot, names, signal)
  const measured = turns.map((turn, i) => {
    const cue = shot.dubbing?.timeline?.[i]
    return cue && cue.end - cue.start >= 0.12 ? { ...turn, start: cue.start, end: cue.end } : turn
  })
  return resolveSpeakers(selection, measured)
}

export type SpeakerMatch = ReturnType<typeof resolveSpeakers>

export async function syncVideo(
  project: Project,
  shot: Shot,
  signal: AbortSignal,
  options: {
    timing: Pick<NonNullable<Shot['lipSync']>, 'start' | 'end' | 'model' | 'offsetMs'>
    match?: SpeakerMatch
    mouth?: Mouth
    base?: ProcessedShot
  },
): Promise<Shot> {
  if (!shot.dubbing || !shot.video) throw Error('请确认本镜头的视频和对白配音。')
  const { timing, match, base, mouth } = options
  if (match && !match.segments.length) throw Error('未找到能可靠匹配的说话人。')
  const { start, end, offsetMs, model } = timing
  const data = {
    kind: 'sync',
    start,
    end,
    offsetMs,
    model: model === 'latentsync' ? model : undefined,
    video: await asVideoData(base?.video ?? shot.video),
    audio: await readDataURL(shot.dubbing.audio),
    mouth,
    segments: match?.segments.map(({ start, end, mouth }) => ({ start, end, mouth })),
  }
  const synced = await decodeMedia(await api<string>('sound', data, signal), 'video', signal)
  return {
    ...shot,
    timing: undefined,
    synced,
    lipSync: {
      model,
      start,
      end,
      offsetMs,
      afterPost: base ? true : undefined,
      segments: match?.segments,
      casting: match && {
        provider: project.agents.director,
        skipped: match.skipped,
        decisions: match.decisions,
      },
    },
    mouth,
    processed: base,
  }
}

export async function reviewSync(
  project: Project,
  episode: Episode,
  index: number,
  completed: Shot,
  signal: AbortSignal,
): Promise<Shot> {
  if (!completed.synced || !completed.lipSync) throw Error('本镜还未同步口型。')
  const sheet = canReview(project)
    ? (await inspectVideo(completed.synced, completed, signal)).sheet
    : undefined
  const updated = { ...episode, shots: episode.shots.map((s, i) => (i === index ? completed : s)) }
  const audit = await auditSync(project, updated, index, sheet, signal)
  signal.throwIfAborted()
  return { ...completed, lipSync: { ...completed.lipSync, audit } }
}
