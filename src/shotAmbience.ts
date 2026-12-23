import { planAmbience, renderAmbience } from './ambience.ts'
import type { Episode } from './types.ts'

export type AmbienceTrack = { fingerprint: string; labels: string[]; audio: Blob; volume: number }

export function activeAmbience(episode: Episode, index: number) {
  const track = episode.shots[index]?.ambience
  return track && track.fingerprint === planAmbience(episode, index).fingerprint ? track : undefined
}

// Single clips can be regenerated. Episode jobs fill missing or outdated tracks only.
export async function addAmbience(
  episode: Episode,
  scope: number | 'episode',
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
) {
  const shots = episode.shots.slice()
  const targets =
    scope === 'episode' ? shots.map((_, i) => i).filter((i) => !activeAmbience(episode, i)) : [scope]
  for (const [done, i] of targets.entries()) {
    signal.throwIfAborted()
    progress(done, targets.length)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    signal.throwIfAborted()
    const shot = shots[i]
    const plan = planAmbience(episode, i)
    const audio = await renderAmbience(plan, signal)
    shots[i] = {
      ...shot,
      ambience: {
        audio,
        fingerprint: plan.fingerprint,
        labels: plan.labels,
        volume: shot.ambience?.volume ?? 1,
      },
    }
  }
  signal.throwIfAborted()
  return { shots, count: targets.length }
}
