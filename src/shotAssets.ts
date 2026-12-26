import type { Asset, Project, Shot } from './types.ts'

const past = /回忆|闪回|童年|幼年|儿时|往昔|旧日|年幼/
function flashbackCue(text: string) {
  if (/(?:切回|回到|转回)(?:现实|当下|现在)|(?:回忆|闪回)结束|(?:不要|取消)(?:回忆|闪回)/.test(text))
    return false
  if (past.test(text)) return true
}

export function assetsForShot(
  p: Project,
  shot: Shot,
  episode = p.episodes.findIndex((e) => e.shots.some((s) => s.id === shot.id)),
  instruction = '',
): Asset[] {
  const description = shot.videoPrompt?.trim() || shot.description
  const scene = shot.scene.trim()
  const cast = new Map(shot.characters.map((name, i) => [name.trim(), i]))
  const visual = shot.videoPrompt?.trim() || [description, shot.camera].join(' ')
  const flashback = flashbackCue(instruction) ?? flashbackCue(visual) ?? flashbackCue(scene)
  const selected = new Map<string, { asset: Asset; score: number }>()
  for (const a of p.assets) {
    const name = a.name.trim()
    if (!name) continue
    if (a.kind === 'scene' && !scene.includes(name)) continue
    if (a.kind === 'character' && !cast.has(name)) continue
    if (
      a.kind === 'prop' &&
      !description.includes(name) &&
      !shot.dialogue.includes(name) &&
      !instruction.includes(name)
    )
      continue
    const here = a.episodes.includes(episode + 1)
    const variant = a.variant.trim()
    // An explicit wardrobe direction can bring back a look from a different episode.
    const requested = !!variant && instruction.includes(variant)
    const named =
      !!variant && (description.includes(variant) || (a.kind === 'scene' && scene.includes(variant)))
    // A flashback-only design is excluded from present action. A child can
    // also be a regular cast member with no other look, so prefer by age softly.
    const flashbackOnly =
      a.kind === 'character' &&
      (/回忆|闪回|往昔|旧日/.test(variant) ||
        /闪回|(?:用于|仅在|出现在)[^，。；\n]{0,25}回忆/.test(a.description))
    if (flashbackOnly && !flashback && !requested && !named) continue
    const pastLook = flashbackOnly || (a.kind === 'character' && past.test(variant))
    if (episode >= 0 && a.episodes.length && !here && !requested && !named) continue
    const score =
      (a.kind === 'scene' && scene === name ? 64 : 0) +
      (requested ? 32 : 0) +
      (named ? 16 : 0) +
      (a.kind === 'character' && pastLook === !!flashback ? 8 : 0) +
      (here ? 4 : 0) +
      (scene && a.description.includes(scene) ? 2 : 0) +
      (a.image && !a.imageOutdated ? 1 : 0)
    const key = a.kind === 'scene' ? 'scene' : a.kind + ':' + name
    if (score > (selected.get(key)?.score ?? -1)) selected.set(key, { asset: a, score })
  }
  // Keep prompts, previews and frame cache inputs in the same order regardless
  // of how a project's asset library is sorted.
  const order = (a: Asset) =>
    a.kind === 'character'
      ? cast.get(a.name.trim())!
      : a.kind === 'scene'
        ? shot.characters.length
        : shot.characters.length + 1
  return [...selected.values()].map((s) => s.asset).sort((a, b) => order(a) - order(b))
}
