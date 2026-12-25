import { exportCut } from './preview.ts'
import { activeAmbience, addAmbience } from './shotAmbience.ts'
import { prepareVoiceForVideo } from './shotTimeline.ts'
import { playable } from './sound.ts'
import type { Project, Episode, Shot } from './types.ts'

export function exportTake(s: Shot) {
  return s.takeState && s.takeState !== 'approved' && s.lastApproved?.video ? { ...s, ...s.lastApproved } : s
}

// Render a snapshot only. Choosing subtitles or falling back to a previously
// approved take for this export must not change the editor's current take.
export async function prepareCut(
  p: Project,
  episode: Episode,
  signal: AbortSignal,
  onlyShot?: number,
  subtitles?: boolean,
) {
  signal.throwIfAborted()
  if (!episode.shots.length) throw Error('本集还没有分镜。')
  if (onlyShot !== undefined && !episode.shots[onlyShot]) throw Error('找不到指定的镜头。')
  const ep = {
    ...episode,
    shots: episode.shots.map((s, i) => (onlyShot === undefined || i === onlyShot ? exportTake(s) : s)),
    subtitles:
      subtitles === undefined
        ? episode.subtitles
        : { enabled: subtitles, shots: episode.subtitles?.shots ?? {} },
  }
  for (const [i, s] of ep.shots.entries()) {
    if (onlyShot !== undefined && i !== onlyShot) continue
    if (!playable(s)?.size) throw Error('镜头 ' + (i + 1) + ' 缺少视频。')
    ep.shots[i] = await prepareVoiceForVideo(p, s, signal)
    if (s.ambience && !activeAmbience(ep, i)) ep.shots = (await addAmbience(ep, i, signal, () => {})).shots
  }
  return ep
}

export async function exportEpisode(
  p: Project,
  episode: Episode,
  signal: AbortSignal,
  progress: (n: number) => void,
  onlyShot?: number,
  subtitles?: boolean,
) {
  const cut = await prepareCut(p, episode, signal, onlyShot, subtitles)
  return exportCut(cut, p.ratio, signal, progress, onlyShot)
}
