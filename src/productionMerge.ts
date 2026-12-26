import type { Step } from './generate.ts'
import { inImageScope } from './imagePlan.ts'
import { changeTake } from './localTake.ts'
import { mediaAgent, shotVideoAgent, usesLocalVideo } from './media.ts'
import { assetsForShot } from './shotAssets.ts'
import type { Asset, Project, Shot } from './types.ts'

type Work = Step | { action: 'frames'; index: number; id?: string; planned?: boolean }

function targets(job: Step) {
  return job.unit ? [...job.unit.ids, ...(job.unit.second ?? [])] : job.id ? [job.id] : []
}

function episodeAssets(p: Project, index: number) {
  return p.assets.filter((a) => inImageScope(a, { kind: 'episode', episode: index + 1 }))
}

// Multiple episodes can read a design. A new outfit for the same actor must
// wait for that actor's reference, even when it has a different asset ID.
export function jobLocks(p: Project, jobs: Work[], instruction = ''): string[] | undefined {
  const keys = new Set<string>()
  let byId: Map<string, Asset> | undefined
  function asset(a: Asset, prefix: '' | 'read:') {
    keys.add(prefix + 'asset:' + a.id)
    if (a.kind === 'character' && a.name.trim()) keys.add(prefix + 'character:' + a.name.trim())
  }
  for (const job of jobs) {
    if (job.action === 'image') {
      byId ??= new Map(p.assets.map((a) => [a.id, a]))
      const ids = targets(job)
      if (!ids.length || ids[0] !== job.id) return
      for (const id of ids) {
        const a = byId.get(id)
        if (!a) return
        asset(a, '')
      }
      if (job.unit?.reuse) {
        const source = byId.get(job.unit.reuse)
        if (!source) return
        asset(source, 'read:')
      }
    } else if (job.action === 'shots' || job.action === 'video' || job.action === 'frames') {
      const episode = p.episodes[job.index]
      if (!episode) return
      keys.add('episode:' + job.index)
      if (job.action === 'shots') {
        for (const a of episodeAssets(p, job.index)) keys.add('read:assetDescription:' + a.id)
      } else if (job.action === 'frames' && job.planned) {
        // A storyboard that has not been generated yet can pick any design.
        for (const a of p.assets) asset(a, 'read:')
      } else {
        const shots = job.id ? episode.shots.filter((s) => s.id === job.id) : episode.shots
        if (job.id && shots.length !== 1) return
        for (const shot of shots)
          for (const a of assetsForShot(p, shot, job.index, instruction)) asset(a, 'read:')
      }
    } else return
  }
  return keys.size ? [...keys] : undefined
}

function check(valid: unknown): asserts valid {
  if (!valid) throw Error('制作目标或输入已变动，未覆盖现有内容。请核对后重新生成。')
}

// Editor snapshots are immutable. Compare media by identity, never by
// stringifying a project (Blob values would all compare as empty objects).
function same<T extends object>(a: T, b: T, ignore: (keyof T)[] = []) {
  if (a === b) return true
  const fields = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof T)[])
  for (const k of fields) {
    if (ignore.includes(k) || a[k] === b[k]) continue
    const x = a[k],
      y = b[k]
    if (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i]))
      continue
    return false
  }
  return true
}

function checkDesigns(a: Asset[], b: Asset[], textOnly = false) {
  check(
    a.length === b.length &&
      a.every((item, i) => same(item, b[i], textOnly ? ['image', 'imageOutdated'] : [])),
  )
}

function mergeImages(latest: Project, input: Project, result: Project, job: Step): Project {
  const ids = new Set(targets(job))
  check(job.id && ids.has(job.id) && input.portrait === latest.portrait)
  check(same(mediaAgent(input, 'image'), mediaAgent(latest, 'image')))
  const before = new Map(input.assets.map((a) => [a.id, a]))
  const produced = new Map(result.assets.map((a) => [a.id, a]))
  const assets = latest.assets.map((a) => {
    if (!ids.delete(a.id)) return a
    const old = before.get(a.id)
    const next = produced.get(a.id)
    check(old && next?.image && same(a, old))
    return { ...a, image: next.image, imageOutdated: next.imageOutdated }
  })
  check(!ids.size)
  const target = before.get(job.id)!
  if (target.kind === 'character') {
    const reference = (a: Asset) =>
      a.kind === 'character' &&
      a.name.trim() === target.name.trim() &&
      a.id !== target.id &&
      !!a.image &&
      !a.imageOutdated
    const reuse = job.unit?.reuse
    const source = (p: Project) => (reuse ? p.assets.find((a) => a.id === reuse) : p.assets.find(reference))
    const a = source(input),
      b = source(latest)
    check((!reuse && a === b) || (a && b && same(a, b)))
  }
  return { ...latest, assets }
}

function checkVideo(before: Shot, current: Shot, output: Shot) {
  if (current === before || current === output) return
  // onLocalRun and onRendered may already have published a pending receipt,
  // the provisional take or its alternate. Only accept this run's checkpoint.
  const pending = current.pendingRun?.id
  if (before.pendingRun) check(pending === before.pendingRun.id)
  if (pending)
    check(
      pending === output.renderRun?.id ||
        pending === output.alternative?.renderRun?.id ||
        output.takeHistory?.at(-1)?.id === pending,
    )
  // An automatic retry can have published its first take before the second
  // run was submitted. A different video cannot be attributed to this job.
  check(
    current.video === before.video ||
      current.video === output.video ||
      (pending && current.renderRun && current.renderRun.id === current.pendingRun?.parent),
  )
  check(current.seconds === before.seconds || current.seconds === output.seconds)
  check(
    current.firstFrame === before.firstFrame ||
      current.firstFrame === output.firstFrame ||
      (pending && current.autoFrameKey && output.alternative?.renderRun?.id === pending),
  )
  if (pending || (output.video && output.video !== before.video && current.video === output.video)) {
    const inputs: (keyof Shot)[] = [
      'id',
      'description',
      'dialogue',
      'camera',
      'scene',
      'characters',
      'videoPrompt',
      'expectation',
      'transition',
      'beatCue',
      'voiceDirection',
      'intonation',
      'wanEndFrame',
      'keyFrame',
      's2v',
      'tierOverride',
      'directorTier',
      'lightx2v',
    ]
    check(inputs.every((key) => current[key] === before[key]))
    return
  }
  check(
    same(before, current, [
      'draftDirection',
      'firstFrame',
      'autoFrameKey',
      'storyFirst',
      'framesOutdated',
      'frameReview',
      'videoOutdated',
    ]),
  )
}

export function mergeProductionResult(
  latest: Project,
  input: Project,
  result: Project,
  job: Step,
  instruction = '',
): Project {
  check(input.id === latest.id && result.id === input.id)
  check(
    input.ratio === latest.ratio &&
      same(input.style, latest.style) &&
      input.memoryEnabled === latest.memoryEnabled &&
      (!input.memoryEnabled || input.memory === latest.memory),
  )
  if (job.action === 'image') return mergeImages(latest, input, result, job)
  if (job.action !== 'shots' && job.action !== 'video') throw Error('此操作需要独占项目。')
  check(
    input.agents.director === latest.agents.director &&
      input.agentOptions?.director === latest.agentOptions?.director &&
      input.simpleScenes === latest.simpleScenes &&
      input.audioPlan === latest.audioPlan,
  )
  const { index } = job
  const before = input.episodes[index],
    current = latest.episodes[index],
    output = result.episodes[index]
  check(before && current && output && same(before, current, ['shots', 'shotSource', 'music', 'subtitles']))
  const episodes = latest.episodes.slice()
  if (job.action === 'shots') {
    check(
      input.shotLength === latest.shotLength &&
        input.episodeMinutes === latest.episodeMinutes &&
        usesLocalVideo(input) === usesLocalVideo(latest) &&
        output.shots.length,
    )
    if (input.assets !== latest.assets)
      checkDesigns(episodeAssets(input, index), episodeAssets(latest, index), true)
    // The director publishes provisional shots, then replaces only their audits.
    const original =
      current.shots.length === before.shots.length &&
      current.shots.every((s, i) => same(s, before.shots[i])) &&
      current.shotSource === before.shotSource
    const draft =
      current.shots.length === output.shots.length &&
      current.shots.every((s, i) => same(s, output.shots[i], ['audit'])) &&
      current.shotSource === output.shotSource
    check(original || draft)
    episodes[index] = { ...current, shots: output.shots, shotSource: output.shotSource }
  } else {
    const pos = before.shots.findIndex((s) => s.id === job.id)
    check(pos >= 0 && output.shots[pos]?.id === job.id && current.shots.length === before.shots.length)
    check(
      before.shots.every((s, i) => s.id === current.shots[i].id && (i === pos || same(s, current.shots[i]))),
    )
    const shot = before.shots[pos]
    check(
      before.shotSource === current.shotSource &&
        input.portrait === latest.portrait &&
        same(shotVideoAgent(input, shot), shotVideoAgent(latest, shot)),
    )
    if (input.assets !== latest.assets)
      checkDesigns(
        assetsForShot(input, shot, index, instruction),
        assetsForShot(latest, shot, index, instruction),
      )
    checkVideo(shot, current.shots[pos], output.shots[pos])
    // Invalidate a dependent next shot against the original take, even if a
    // progress callback already replaced the displayed video in this slot.
    const shots = current.shots.slice()
    shots[pos] = shot
    episodes[index] = { ...current, shots: changeTake(shots, pos, output.shots[pos]) }
  }
  return { ...latest, episodes }
}
