import { api } from './api.ts'
import { demoResult } from './demo.ts'
import { readDataURL } from './importFiles.ts'
import { previewImage, previewVideo } from './preview.ts'
import { assetsForShot, buildPrompt, imagePrompt, parseResult, videoPrompt, wanPrompt } from './skills.ts'
import { hasBody, record } from './project.ts'
import { mediaAgent } from './media.ts'
import { canReuseImage, sameLook, planImages, type ImageUnit } from './imagePlan.ts'
import { outfitSheet, splitOutfitSheet } from './outfitSheet.ts'
import { isTextCLI, type Asset, type Project, type Provider, type Reference, type Task } from './types.ts'

export type Action = Task | 'image' | 'video'
export type Step = { action: Action; index: number; id?: string; label: string; unit?: ImageUnit }

export function imageSteps(p: Project, index: number, units: ImageUnit[]): Step[] {
  const byId = new Map(p.assets.map((asset) => [asset.id, asset]))
  return units.map((unit) => {
    const asset = byId.get(unit.ids[0])!
    const variants = [asset.variant, unit.second && byId.get(unit.second[0])?.variant].filter(Boolean)
    const label = [asset.name, variants.join(' / ')].filter(Boolean).join(' · ')
    return { action: 'image', index, id: asset.id, unit, label: (unit.reuse ? '复用 ' : '制作 ') + label }
  })
}

function roleFor(action: Task) {
  return action === 'analyze' ? 'analyst' : action === 'shots' ? 'director' : 'writer'
}
export function providerFor(p: Project, action: Action): Provider | 'comfyui' {
  if (action === 'image' || action === 'video') return mediaAgent(p, action).provider
  return p.agents[roleFor(action)]
}
export function optionsFor(p: Project, action: Action) {
  if (action === 'image' || action === 'video') return
  return p.agentOptions?.[roleFor(action)]
}

export function steps(p: Project, action: Action, index: number, id?: string, all = false): Step[] {
  if (action === 'image') {
    if (!id) return imageSteps(p, index, planImages(p.assets, { kind: 'all' }, 'single'))
    return p.assets
      .filter((a) => a.id === id)
      .map((a) => ({
        index,
        action,
        id: a.id,
        label: '制作 ' + [a.name, a.variant].filter(Boolean).join(' · '),
      }))
  }
  if (action === 'video') {
    return p.episodes[index].shots.flatMap((s, i) =>
      (id ? s.id === id : !s.video)
        ? [
            {
              index,
              action,
              id: s.id,
              label: '第 ' + (index + 1) + ' 集 · 镜头 ' + (i + 1),
            },
          ]
        : [],
    )
  }
  if (action === 'outline' || action === 'analyze')
    return [{ index, action, label: action === 'outline' ? '生成剧本大纲' : '分析全剧资产' }]
  return p.episodes.flatMap((e, i) => {
    if (all ? (action === 'body' ? hasBody(e) : e.shots.length > 0) : i !== index) return []
    return [{ index: i, action, label: '第 ' + (i + 1) + ' 集' + (action === 'body' ? '正文' : '分镜') }]
  })
}

async function styleRef(p: Project): Promise<Reference> {
  const url = p.style.image
  const data = url.startsWith('data:') ? url : await readDataURL(await (await fetch(url)).blob())
  return { type: 'image', name: '风格参考', data }
}
const visualRef = (a: Asset): Reference => ({ name: a.name, type: 'image', data: a.image! })

// Limit only the copies sent for generation. Original uploads remain intact.
export async function mediaRefs(refs: Reference[]) {
  const limit = 16 * 1024 * 1024
  if (refs.reduce((n, r) => n + r.data.length, 0) <= limit) return refs
  const resized: Reference[] = []
  for (const ref of refs) {
    if (ref.data.length < limit / refs.length) {
      resized.push(ref)
      continue
    }
    const img = new Image()
    img.src = ref.data
    await img.decode()
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1440 / Math.max(img.width, img.height))
    canvas.width = Math.max(1, Math.round(img.width * scale))
    canvas.height = Math.max(1, Math.round(img.height * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    resized.push({ ...ref, data: canvas.toDataURL('image/jpeg', 0.88) })
  }
  if (resized.reduce((n, r) => n + r.data.length, 0) > limit)
    throw Error('参考图过大，请压缩 ' + resized.map((r) => r.name).join('、'))
  return resized
}

async function videoBlob(data: string) {
  if (!/^data:video\/(mp4|webm);base64,\S/.test(data)) throw Error('未收到可用的视频文件。')
  return (await fetch(data)).blob()
}

async function produce(
  p: Project,
  step: Step,
  instruction: string,
  signal: AbortSignal,
): Promise<Partial<Project>> {
  const { action, index, id } = step
  const provider = providerFor(p, action)
  if (action === 'image') {
    const agent = mediaAgent(p, 'image')
    const textOnly = provider === 'comfyui' && agent.model !== 'flux-2-klein-4b'
    const unit = step.unit
    const byId = new Map(p.assets.map((a) => [a.id, a]))
    const asset = byId.get(id!)
    const second = unit?.second && byId.get(unit.second[0])
    const changed = '资产清单已变动，请重新选择待生成的造型。'
    if (!asset || (unit?.second && !second)) throw Error(changed)
    if (unit) {
      const validate = (target: Asset, ids: string[]) => {
        if (ids[0] !== target.id || target.image) throw Error(changed)
        for (const copy of ids.slice(1)) {
          const other = byId.get(copy)
          if (!other || other.image || !sameLook(target, other)) throw Error(changed)
        }
      }
      validate(asset, unit.ids)
      if (second) validate(second, unit.second!)
      if (unit.reuse) {
        const source = byId.get(unit.reuse)
        if (second || !source || !canReuseImage(source, asset)) throw Error(changed)
        return {
          assets: p.assets.map((a) =>
            unit.ids.includes(a.id) ? { ...a, image: source.image, imageOutdated: undefined } : a,
          ),
        }
      }
    }
    const sheet = second && outfitSheet(p, asset, second)
    const portrait = asset.kind === 'character' && p.portrait.includes('三视图')
    const ratio = sheet?.ratio ?? (portrait ? '16:9' : asset.kind === 'character' ? '3:4' : p.ratio)
    const previous =
      asset.kind === 'character'
        ? p.assets.find(
            (a) =>
              a.kind === 'character' &&
              a.name.trim() === asset.name.trim() &&
              a.id !== id &&
              a.image &&
              !a.imageOutdated,
          )
        : null
    const image =
      provider === 'demo'
        ? await previewImage(p, asset)
        : await api(
            'image',
            {
              ...agent,
              prompt:
                (!textOnly && (provider === 'comfyui' || previous)
                  ? '图1仅提供画面风格。' +
                    (previous ? '图2是同一角色，保持面部特征一致。服装以本次设计为准。' : '') +
                    '\n'
                  : '') +
                (sheet?.prompt ?? imagePrompt(p, asset)) +
                '\n' +
                instruction,
              ratio,
              refs: textOnly
                ? []
                : await mediaRefs([await styleRef(p), ...(previous ? [visualRef(previous)] : [])]),
            },
            signal,
          )
    if (!sheet && !/^data:image\/[\w.+-]+;base64,\S/.test(image)) throw Error('未收到可用的图片文件。')
    signal.throwIfAborted()
    // Commit both halves together, only after the entire sheet decodes and splits.
    const [firstImage, secondImage] =
      sheet && second
        ? provider === 'demo'
          ? [image, await previewImage(p, second)]
          : await splitOutfitSheet(image, sheet.axis)
        : [image]
    return {
      assets: p.assets.map((a) => {
        const result =
          a.id === id || unit?.ids.includes(a.id)
            ? firstImage
            : unit?.second?.includes(a.id)
              ? secondImage
              : undefined
        return result ? { ...a, image: result, imageOutdated: undefined } : a
      }),
    }
  }
  if (action === 'video') {
    const episode = p.episodes[index]
    const shot = episode.shots.find((s) => s.id === id)!
    const designs = assetsForShot(p, shot)
    const visuals = designs.filter((a) => a.image)
    if (provider === 'comfyui') {
      // The first frame anchors the whole clip. Prefer a scene over concept
      // sheets with several views of the same person, and use props last.
      const rank = (a: Asset) =>
        a.kind === 'prop' ? 3 : a.kind === 'scene' ? 1 : p.portrait.includes('三视图') ? 2 : 0
      visuals.sort((a, b) => rank(a) - rank(b))
    }
    const refs: Reference[] =
      provider === 'comfyui' && shot.firstFrame
        ? [{ type: 'image', name: '镜头首帧', data: shot.firstFrame }]
        : visuals.slice(0, provider === 'comfyui' ? 1 : 6).map(visualRef)
    const video =
      provider === 'demo'
        ? await previewVideo(p, shot, signal)
        : await api(
            'video',
            {
              ...mediaAgent(p, 'video'),
              prompt:
                provider === 'comfyui'
                  ? wanPrompt(p, shot, instruction, shot.videoPrompt?.trim() ? designs : visuals)
                  : videoPrompt(p, shot) + '\n' + instruction,
              ratio: p.ratio,
              seconds: shot.seconds,
              refs: await mediaRefs(provider === 'comfyui' || refs.length ? refs : [await styleRef(p)]),
            },
            signal,
          ).then(videoBlob)
    const shots = episode.shots.map((s) =>
      s.id === id ? { ...s, video, synced: undefined, videoOutdated: undefined } : s,
    )
    return { episodes: p.episodes.map((e, i) => (i === index ? { ...e, shots } : e)) }
  }
  if (provider === 'comfyui') throw Error('ComfyUI 仅支持生成图片和视频。')
  // Limit the prompt, parser and offline planner together. Keep the project's
  // preferred shot length intact when switching back to another video service.
  if (action === 'shots' && mediaAgent(p, 'video').provider === 'comfyui') {
    p = { ...p, shotLength: Math.min(p.shotLength, 5) }
  }
  if (provider === 'demo') {
    await new Promise((resolve) => setTimeout(resolve, 60))
    return demoResult(p, action, index, instruction)
  }
  // Keep the original uploads in the project. Exclude even their file names
  // from the prompt when using a text-only CLI.
  const input = isTextCLI(provider) ? { ...p, references: p.references.filter((r) => r.type === 'text') } : p
  const prompt = buildPrompt(input, action, index, instruction)
  const refs =
    action === 'outline' || action === 'body' ? input.references.filter((r) => r.type !== 'text') : []
  return parseResult(
    p,
    action,
    index,
    await api('text', { ...optionsFor(p, action), provider, prompt, refs }, signal),
  )
}

// Commit one successful step at a time. A retry can target just the unfinished work.
export async function perform(p: Project, step: Step, instruction: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const result = await produce(p, step, instruction, signal)
  signal.throwIfAborted()
  const next = { ...p, ...result }
  if (step.action === 'shots') {
    const e = next.episodes[step.index]
    next.episodes[step.index] = { ...e, shotSource: e.body }
  }
  if (step.action === 'analyze') {
    next.stale = false
    // Reuse images only for unchanged descriptions.
    next.assets = next.assets.map((a) => {
      const old = p.assets.find(
        (b) =>
          b.kind === a.kind &&
          b.name === a.name &&
          b.variant === a.variant &&
          a.description === b.description,
      )
      return old ? { ...a, image: old.image, imageOutdated: old.imageOutdated } : a
    })
  }
  if (step.action === 'body' && p.assets.length) next.stale = true
  return step.action === 'body' || step.action === 'outline' ? record(next, step.label) : next
}
