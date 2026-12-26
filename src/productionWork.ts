import type { DeskTarget, DeskEdit } from './DesignDesk.tsx'
import { perform, providerFor, steps, type Step } from './generate.ts'
import { mergeProductionResult } from './productionMerge.ts'
import { applyShotDraft } from './shotDraft.ts'
import type { Project } from './types.ts'
import type { ImageUnit } from './imagePlan.ts'

// Preserve the order of a character's wardrobe changes. The second image
// can use the first as its reference, even when other actors finish earlier.
export function imageGroups(p: Project, units: ImageUnit[]) {
  const byId = new Map(p.assets.map((a) => [a.id, a]))
  const groups = new Map<string, ImageUnit[]>()
  for (const unit of units) {
    const target = byId.get(unit.ids[0])
    const key =
      target?.kind === 'character' && target.name.trim()
        ? 'character:' + target.name.trim()
        : 'asset:' + unit.ids[0]
    const group = groups.get(key) ?? []
    group.push(unit)
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function designJob(p: Project, target: DeskTarget) {
  if (target.kind === 'frames') return { action: 'frames' as const, index: target.index }
  if (target.kind !== 'image') return steps(p, 'shots', target.index)[0]
  const asset = p.assets.find((a) => a.id === target.assetId)
  if (asset) return steps(p, 'image', (asset.episodes[0] || 1) - 1, asset.id)[0]
}

export function slotFor(p: Project, job: Step) {
  if (job.unit?.reuse) return false
  const provider = providerFor(p, job.action, job)
  if (job.action === 'video') return false
  if (provider === 'demo') return job.action === 'shots' ? ('text' as const) : false
  if (provider === 'comfyui') return true
  if (job.action === 'image') return 'cloudImage' as const
  return 'text' as const
}

// Both the main canvas and design windows publish into the latest project.
// A director can publish several drafts before the final audit is complete.
export async function performStep(
  read: () => Project,
  update: (patch: Partial<Project>) => void,
  job: Step,
  note: string,
  signal: AbortSignal,
  hooks: NonNullable<Parameters<typeof perform>[4]>,
) {
  const input = read()
  function publish(output: Project) {
    signal.throwIfAborted()
    const merge = job.action === 'image' || job.action === 'shots' || job.action === 'video'
    const result = merge ? mergeProductionResult(read(), input, output, job, note) : output
    update(result)
    return result
  }
  const output = await perform(input, job, note, signal, {
    ...hooks,
    onStoryboard(episodes, done, total) {
      publish({ ...input, episodes })
      hooks.onStoryboard?.(episodes, done, total)
    },
  })
  return publish(output)
}

export function editDesign(p: Project, target: DeskTarget, edit: DeskEdit): Partial<Project> {
  if (target.kind === 'image') {
    const asset = p.assets.find((a) => a.id === target.assetId)
    if (!asset || (asset.description !== edit.baseDescription && asset.description !== edit.description))
      throw Error('资产描述已变动，请核对后再保存。')
    return {
      assets: p.assets.map((a) =>
        a === asset ? { ...a, description: edit.description, imageOutdated: !!a.image } : a,
      ),
    }
  }
  const episode = p.episodes[target.index]
  const shot = episode?.shots.find((s) => s.id === edit.shotId)
  if (!shot) throw Error('原镜头已变动，请重新选择。')
  if (shot.pendingRun) throw Error('请先处理本镜头待找回的任务。')
  const base = { ...shot, description: edit.baseDescription, dialogue: edit.baseDialogue ?? shot.dialogue }
  const next = applyShotDraft(
    base,
    { ...base, description: edit.description, dialogue: edit.dialogue ?? base.dialogue },
    shot,
  )
  return {
    episodes: p.episodes.map((ep, i) =>
      i === target.index ? { ...ep, shots: ep.shots.map((s) => (s === shot ? next : s)) } : ep,
    ),
  }
}
