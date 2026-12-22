import type { Asset } from './types.ts'

export type ImageScope =
  { kind: 'all' } | { kind: 'episode'; episode: number } | { kind: 'character'; name: string }
export type ImageMode = 'single' | 'pair' | 'sample'
export type ImageUnit = { ids: string[]; second?: string[]; reuse?: string }

const trim = (text?: string) => text?.trim() ?? ''

export function inImageScope(asset: Asset, scope: ImageScope): boolean {
  if (scope.kind === 'character') return asset.kind === 'character' && trim(asset.name) === trim(scope.name)
  if (scope.kind === 'episode')
    return (
      Number.isInteger(scope.episode) &&
      scope.episode > 0 &&
      (!asset.episodes?.length || asset.episodes.includes(scope.episode))
    )
  return true
}

function lookKey(asset: Asset) {
  const name = trim(asset.name)
  if (!name) return JSON.stringify([null, asset.id])
  return JSON.stringify([name, trim(asset.variant), trim(asset.description).replace(/\s+/g, ' ')])
}

export function sameLook(a: Asset, b: Asset): boolean {
  return a.kind === 'character' && b.kind === 'character' && lookKey(a) === lookKey(b)
}

export function canReuseImage(source: Asset, target: Asset): boolean {
  return !!source.image && !source.imageOutdated && !target.image && sameLook(source, target)
}

type Look = { variant: string; unit: ImageUnit }

function pairLooks(looks: Look[], paired: Set<ImageUnit>) {
  const counts = new Map<string, number>()
  for (const { variant } of looks) counts.set(variant, (counts.get(variant) ?? 0) + 1)
  while (looks.length > 1) {
    const first = looks.shift()!
    // Prefer the earliest compatible look, unless that would strand a repeated variant (A B C C).
    const compatible = looks.filter((look) => look.variant !== first.variant)
    if (!compatible.length) break
    const next = compatible.find((look) => counts.get(look.variant)! * 2 > looks.length) ?? compatible[0]
    looks.splice(looks.indexOf(next), 1)
    first.unit.second = next.unit.ids
    paired.add(next.unit)
    for (const { variant } of [first, next]) counts.set(variant, counts.get(variant)! - 1)
  }
}

export function planImages(
  assets: Asset[],
  scope: ImageScope,
  mode: ImageMode,
  excluded?: ReadonlySet<string>,
): ImageUnit[] {
  const sources = new Map<string, string>()
  const covered = new Set<string>()
  const groups = new Map<string, Look & { name: string }>()
  const others: ImageUnit[] = []
  for (const asset of assets) {
    if (excluded?.has(asset.id)) continue
    const selected = inImageScope(asset, scope)
    if (asset.kind !== 'character') {
      if (selected && !asset.image && mode !== 'sample') others.push({ ids: [asset.id] })
      continue
    }
    const name = trim(asset.name)
    const variant = trim(asset.variant)
    const key = lookKey(asset)
    if (asset.image) {
      // A matching reference can come from another episode. Only in-scope pictures count as samples.
      if (!asset.imageOutdated && !sources.has(key)) sources.set(key, asset.id)
      if (selected) covered.add(name)
    } else if (selected) {
      const existing = groups.get(key)
      if (existing) existing.unit.ids.push(asset.id)
      else groups.set(key, { name, variant, unit: { ids: [asset.id] } })
    }
  }

  const units: ImageUnit[] = []
  const candidates = new Map<string, Look[]>()
  for (const [key, look] of groups) {
    const { name, variant, unit } = look
    if (mode === 'sample' && covered.has(name)) continue
    covered.add(name)
    const source = sources.get(key)
    if (source) unit.reuse = source
    else if (mode === 'pair' && name && variant) {
      const queue = candidates.get(name) ?? []
      queue.push(look)
      candidates.set(name, queue)
    }
    units.push(unit)
  }
  const paired = new Set<ImageUnit>()
  for (const looks of candidates.values()) pairLooks(looks, paired)
  return units.filter((unit) => !paired.has(unit)).concat(others)
}
