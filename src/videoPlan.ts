import { shotVideoAgent, h3Model, comfyVideoStatus, wanSoundModel, wan14Model } from './media.ts'
import { plannedModel } from './localTake.ts'
import { isPreview } from './videoSource.ts'
import type { Project, Shot, ComfyStatus } from './types.ts'
import type { Step } from './generate.ts'

export type VideoRange = 'shots' | 'episode' | 'all'
export type VideoSelection = {
  range: VideoRange
  index: number
  selected?: ReadonlySet<string>
  // Reopen a previous selection, including shots from more than one episode.
  reviewIds?: ReadonlySet<string>
  missing?: boolean
  previews?: boolean
  // Only the single-shot "重新生成" path can replace a finished clip.
  retakeId?: string
}
export type VideoItem = { shot: Shot; index: number; pos: number; label: string }

// One route selection for interactive batches and desktop automation.
// A per-shot tier or explicit control always wins over optional routing.
export function videoModelFor(
  p: Project,
  s: Shot,
  state?: ComfyStatus,
  routing = p.wanRouting,
  allowH3 = p.routeH3Action,
) {
  const profile = shotVideoAgent(p, s)
  if (p.mediaAgents?.premiumVideo || s.tierOverride || profile.provider !== 'comfyui') return profile.model
  if (
    profile.model === h3Model.id ||
    !state?.localRuns ||
    !routing ||
    s.s2v?.pose ||
    s.s2v?.continuity === 'previous' ||
    s.lightx2v !== undefined
  )
    return profile.model
  const id = plannedModel(
    s,
    !!allowH3 &&
      !!state?.videos?.[h3Model.id]?.ready &&
      h3Model.resolutions.some((r) => r === (profile.resolution || '480p')),
  )
  const status = comfyVideoStatus(state, id)
  if (id === wanSoundModel.id && profile.resolution === '720p') return profile.model
  if (
    !status?.ready ||
    (id === wan14Model.id && (!state?.lightx2v?.ready || (s.wanEndFrame && !state.lightx2v.firstLast)))
  )
    return profile.model
  return id
}

export function videoStats(shots: Shot[]) {
  const previews = shots.filter(isPreview).length
  const missing = shots.filter((s) => !s.video).length
  return { previews, missing, finished: shots.length - missing - previews }
}
export function clipLabel(shot: Shot) {
  if (!shot.video) return '待生成'
  if (isPreview(shot)) return '离线预演'
  return shot.videoSource === 'comfyui'
    ? shot.renderRun?.model === h3Model.id
      ? 'MiniMax H3 正式视频 · 24 fps' + (shot.renderRun.h3Audio ? ' · 配音引导' : ' · 仅图文')
      : 'Wan 正式视频'
    : shot.videoSource === 'gemini'
      ? 'Gemini 正式视频'
      : shot.videoSource === 'customVideo'
        ? '自定义 API 正式视频'
        : '已有视频'
}

export function videoJob({ index, shot, label }: VideoItem): Step {
  return { action: 'video', index, id: shot.id, label }
}
export function planVideos(p: Project, selection: VideoSelection) {
  const { range, index, selected, missing = true, previews = true, retakeId } = selection
  const items: VideoItem[] = []
  const blocked: VideoItem[] = []
  const chosen: VideoItem[] = []
  let emptyEpisodes = 0
  for (const [i, ep] of p.episodes.entries()) {
    if (!selection.reviewIds && range !== 'all' && index !== i) continue
    if (!ep.shots.length) emptyEpisodes++
    for (const [pos, shot] of ep.shots.entries()) {
      if (selection.reviewIds && !selection.reviewIds.has(shot.id)) continue
      const { provider } = shotVideoAgent(p, shot)
      const item = { index: i, pos, shot, label: '第 ' + (i + 1) + ' 集 · 镜头 ' + (pos + 1) }
      items.push(item)
      const explicit = range === 'shots' && shot.id === retakeId
      if (range === 'shots' && !selected?.has(shot.id)) continue
      if (shot.video) {
        if (isPreview(shot)) {
          if (!explicit && (provider === 'demo' || !previews)) continue
        } else if (!explicit || provider === 'demo') continue
      } else if (!missing) continue
      if (provider === 'comfyui' && (!Number.isInteger(shot.seconds) || shot.seconds < 3 || shot.seconds > 5))
        blocked.push(item)
      else chosen.push(item)
    }
  }
  return { items, chosen, blocked, emptyEpisodes }
}
