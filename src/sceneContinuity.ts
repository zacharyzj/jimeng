import { assetsForShot } from './shotAssets.ts'
import type { Asset, Episode, Project, Shot } from './types.ts'

type Visit = { asset?: Asset; shared: boolean; first: number; previous?: number; previousEnd?: string }

// The location is shared across episodes. Carry blocking forward only within
// the episode, since another episode may begin at a different point in time.
function indexVisits(p: Project, draft?: Episode) {
  const visits = new Map<string, Visit>()
  const locations = new Map<string, Visit>()
  for (const [i, episode] of (draft ? [draft] : p.episodes).entries()) {
    const previous = new Map<string, { first: number; pos: number }>()
    for (const [pos, shot] of episode.shots.entries()) {
      const asset = assetsForShot(p, shot, draft ? -1 : i).find((a) => a.kind === 'scene')
      const name = asset?.name.trim() || shot.scene.trim()
      if (!name) continue
      const prior = previous.get(name)
      const first = locations.get(name)
      const before = prior && episode.shots[prior.pos]
      const visit = {
        asset,
        shared: !!first,
        first: prior?.first ?? pos,
        previous: prior?.pos,
        previousEnd: before?.expectation?.trim().slice(0, 400),
      }
      if (first) first.shared = true
      else locations.set(name, visit)
      visits.set(shot.id, visit)
      previous.set(name, { first: visit.first, pos })
    }
  }
  return visits
}

// Preview and batching ask about every shot. Keep the index local to each
// immutable project snapshot, rebuilding it when the asset selection changes.
const cache = new WeakMap<Project['episodes'], { assets: Project['assets']; visits: Map<string, Visit> }>()
function projectVisits(p: Project) {
  let entry = cache.get(p.episodes)
  if (!entry || entry.assets !== p.assets) {
    entry = { assets: p.assets, visits: indexVisits(p) }
    cache.set(p.episodes, entry)
  }
  return entry.visits
}

export function sharedScene(p: Project, shot: Shot) {
  return !!p.episodes?.length && !!projectVisits(p).get(shot.id)?.shared
}

// Serialize only the selected layout and shot numbers. Never include the
// reference itself, a different episode's script or another shot's media.
function describe(visit?: Visit) {
  if (!visit?.shared) return
  const { asset, first, previous, previousEnd } = visit
  return {
    first: first + 1,
    layout: asset?.description.trim().slice(0, 480),
    reference: !asset?.image ? 'missing' : asset.imageOutdated ? 'outdated' : 'available',
    previous: previous === undefined ? undefined : previous + 1,
    previousEnd,
  }
}

export function scenePlan(p: Project, shot: Shot) {
  return p.episodes?.length ? describe(projectVisits(p).get(shot.id)) : undefined
}

export function sceneVisits(p: Project, episode: Episode) {
  const visits = p.episodes.includes(episode) ? projectVisits(p) : indexVisits(p, episode)
  return episode.shots.map((s) => {
    const visit = visits.get(s.id)
    return { asset: visit?.asset, plan: describe(visit) }
  })
}
