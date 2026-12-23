import { api, message } from './api.ts'
import { renderCloudVideo } from './cloudVideo.ts'
import type { CloudJob, CustomVideoSettings } from './customVideo.ts'
import { planFrame } from './autoFrame.ts'
import { videoContext } from './shotDesign.ts'
import { directVideo, directionKey, type VideoDirection } from './videoDirector.ts'
import { inspectVideo } from './videoQuality.ts'
import { auditStoryboard } from './directorReview.ts'
import { reviewVideo, type VideoQuality } from './videoReview.ts'
import { planVideos, videoJob } from './videoPlan.ts'
import { demoResult } from './demo.ts'
import { readDataURL } from './importFiles.ts'
import { previewImage, previewVideo } from './preview.ts'
import { buildPrompt, imagePrompt, parseResult, videoPrompt } from './skills.ts'
import { hasBody, record } from './project.ts'
import { mediaAgent, wanAcceleration } from './media.ts'
import { canReuseImage, sameLook, planImages, type ImageUnit } from './imagePlan.ts'
import { outfitSheet, splitOutfitSheet } from './outfitSheet.ts'
import {
  isTextCLI,
  type Asset,
  type MediaProvider,
  type Project,
  type Provider,
  type Reference,
  type Task,
  type Shot,
} from './types.ts'

export type Action = Task | 'image' | 'video'
export type Step = {
  action: Action
  index: number
  id?: string
  label: string
  unit?: ImageUnit
  vision?: boolean
  previewFrame?: boolean
  cloudJob?: CloudJob
}
type GenerationHooks = {
  customImageReferences?: boolean
  customVideo?: CustomVideoSettings
  onCloudTask?: (job: CloudJob) => void
  onStage?: (stage: 'director' | 'frame' | 'video' | 'quality' | 'review') => void
  onDirection?: (direction: VideoDirection) => void
  onFrame?: (frame: string, key: string) => void
  confirmFrame?: (frame: string, direction: VideoDirection) => Promise<'use' | 'redo'>
  onRendered?: (shot: Shot) => void
  onStoryboard?: (episodes: Project['episodes'], done: number, total: number) => void
}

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
export function providerFor(p: Project, action: Action): Provider | MediaProvider {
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
    return planVideos(p, {
      range: id ? 'shots' : all ? 'all' : 'episode',
      index,
      selected: id ? new Set([id]) : undefined,
      retakeId: id,
    }).chosen.map(videoJob)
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

export async function composeFrame(p: Project, prompt: string, picked: Asset[], signal: AbortSignal) {
  signal.throwIfAborted()
  const refs = await mediaRefs(picked.map(visualRef))
  signal.throwIfAborted()
  const frame = await api(
    'image',
    { provider: 'comfyui', model: 'flux-2-klein-4b', ratio: p.ratio, prompt, refs },
    signal,
  )
  signal.throwIfAborted()
  if (!/^data:image\/png;base64,\S/.test(frame)) throw Error('没有收到可用的剧情首帧图片。')
  return frame
}

async function produce(
  p: Project,
  step: Step,
  instruction: string,
  signal: AbortSignal,
  hooks?: GenerationHooks,
): Promise<Partial<Project>> {
  const { action, index, id } = step
  const provider = providerFor(p, action)
  if (action === 'image') {
    const agent = mediaAgent(p, 'image')
    const textOnly =
      (provider === 'comfyui' && agent.model !== 'flux-2-klein-4b') ||
      (provider === 'custom' && hooks?.customImageReferences !== true)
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
      !textOnly && asset.kind === 'character'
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
                (!textOnly && (provider === 'comfyui' || provider === 'custom' || previous)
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
    const pos = episode?.shots.findIndex((s) => s.id === id)
    const shot = episode?.shots[pos]
    if (!shot) throw Error('找不到本次生成的镜头，请重新选择。')
    const agent = mediaAgent(p, 'video')
    const sampling = wanAcceleration(agent, 'video', shot)
    const cloud = provider === 'customVideo' ? hooks?.customVideo : undefined
    if (provider === 'customVideo' && !cloud) throw Error('请先配置自定义视频 API。')
    if (provider !== 'comfyui' && provider !== 'gemini' && provider !== 'demo' && provider !== 'customVideo')
      throw Error('所选服务不支持视频生成。')
    const framed = provider === 'comfyui' || cloud?.mode === 'image'
    let source: Shot = { ...shot, direction: undefined, draftDirection: undefined }
    let video: Blob
    const render = async (request: { job: CloudJob } | { prompt: string; frame?: string }) => {
      if (!cloud) throw Error('视频服务已变动，请重新选择。')
      const { data, job } = await renderCloudVideo(p, shot, cloud, signal, request, hooks?.onCloudTask)
      source = { ...source, videoReceipt: job.token, seconds: job.seconds }
      return videoBlob(data)
    }
    if (step.cloudJob) {
      hooks?.onStage?.('video')
      source.direction = shot.draftDirection ?? shot.direction
      video = await render({ job: step.cloudJob })
    } else if (provider === 'demo') {
      video = await previewVideo(p, shot, signal)
    } else {
      if (cloud?.mode === 'image' && !shot.firstFrame) throw Error('请先在分镜中生成或指定首帧。')
      const timed = cloud && shot.seconds === 3 ? { ...shot, seconds: 4 } : shot
      const { shot: visible, designs } = videoContext(p, timed, index, instruction)
      if (provider === 'comfyui' && (!Number.isInteger(shot.seconds) || shot.seconds < 3 || shot.seconds > 5))
        throw Error('ComfyUI 单镜支持 3 至 5 秒，请先调整分镜时长。')
      // A custom Gemini retake already contains the director's approved video prompt.
      if (framed || (!shot.videoPrompt?.trim() && p.agents.director !== 'demo')) {
        const key = directionKey(p, visible, designs, instruction)
        if (shot.draftDirection?.key === key) source.direction = shot.draftDirection
        else if (shot.direction?.key === key) source.direction = shot.direction
        else {
          if (p.agents.director !== 'demo') hooks?.onStage?.('director')
          source.direction = await directVideo(p, visible, designs, instruction, signal)
          signal.throwIfAborted()
          hooks?.onDirection?.(source.direction)
        }
      }
      let prompt: string
      let refs: Reference[]
      if (framed) {
        let frame = shot.firstFrame
        if (!frame || (!cloud && shot.autoFrameKey !== undefined)) {
          const plan = planFrame(p, visible, instruction, designs, source.direction)
          let redraw = !frame || plan.key !== shot.autoFrameKey
          for (;;) {
            if (!frame || redraw) {
              hooks?.onStage?.('frame')
              frame = await composeFrame(p, plan.prompt, plan.picked, signal)
            }
            signal.throwIfAborted()
            if (!step.previewFrame) break
            if (!hooks?.confirmFrame) throw Error('缺少首帧确认窗口，已停止提交视频。')
            const choice = await hooks.confirmFrame(frame, source.direction!)
            signal.throwIfAborted()
            if (choice === 'use') break
            redraw = true
          }
          if (redraw) {
            source = { ...source, firstFrame: frame, autoFrameKey: plan.key }
            // Only an accepted frame can replace the last one on disk.
            hooks?.onFrame?.(frame, plan.key)
            signal.throwIfAborted()
          }
        }
        refs = [{ type: 'image', name: '镜头首帧', data: frame }]
        prompt = source.direction!.motion
      } else {
        refs = cloud
          ? []
          : designs
              .filter((a) => a.image && !a.imageOutdated)
              .slice(0, 6)
              .map(visualRef)
        if (!cloud && !refs.length) refs = [await styleRef(p)]
        prompt = source.direction
          ? source.direction.frame + '\n' + source.direction.motion
          : videoPrompt(p, visible) + '\n' + instruction
      }
      hooks?.onStage?.('video')
      signal.throwIfAborted()
      refs = await mediaRefs(refs)
      signal.throwIfAborted()
      video = cloud
        ? await render({ prompt, frame: refs[0]?.data })
        : await api(
            'video',
            { ...agent, ...sampling, prompt, ratio: p.ratio, seconds: shot.seconds, refs },
            signal,
          ).then(videoBlob)
    }
    const shots = episode.shots.slice()
    let rendered: Shot = {
      ...source,
      video,
      videoSource: provider,
      videoLightx2v: sampling.lightx2v,
      synced: undefined,
      lipSync: undefined,
      mouth: undefined,
      processed: undefined,
      videoOutdated: undefined,
      quality: undefined,
    }
    signal.throwIfAborted()
    if (provider !== 'demo' && typeof document !== 'undefined') {
      // A slow or failed optional review must never cost a finished render.
      hooks?.onRendered?.(rendered)
      hooks?.onStage?.('quality')
      const { report, sheet } = await inspectVideo(video, rendered, signal)
      signal.throwIfAborted()
      let quality: VideoQuality = report
      if (step.vision && sheet) {
        hooks?.onRendered?.({ ...rendered, quality })
        hooks?.onStage?.('review')
        try {
          const review = await reviewVideo(p, rendered, sheet, signal)
          quality = { ...quality, review }
        } catch (error) {
          signal.throwIfAborted()
          quality = {
            ...quality,
            warnings: [...quality.warnings, '导演看图复核失败，已保留视频。' + message(error)],
          }
        }
      }
      rendered = { ...rendered, quality }
    }
    shots[pos] = rendered
    return { episodes: p.episodes.map((e, i) => (i === index ? { ...e, shots } : e)) }
  }
  if (provider === 'comfyui') throw Error('ComfyUI 仅支持生成图片和视频。')
  if (provider === 'custom') throw Error('自定义图片 API 仅支持生成图片。')
  if (provider === 'customVideo') throw Error('自定义视频 API 仅支持生成视频。')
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
export async function perform(
  p: Project,
  step: Step,
  instruction: string,
  signal: AbortSignal,
  hooks?: GenerationHooks,
) {
  signal.throwIfAborted()
  const result = await produce(p, step, instruction, signal, hooks)
  signal.throwIfAborted()
  const next = { ...p, ...result }
  if (step.action === 'shots') {
    const e = next.episodes[step.index]
    const replace = (shots: Shot[]) =>
      next.episodes.map((ep, i) => (i === step.index ? { ...e, shots, shotSource: e.body } : ep))
    const reviewed = await auditStoryboard(next, e, signal, (draft, done) =>
      hooks?.onStoryboard?.(replace(draft), done, e.shots.length),
    )
    signal.throwIfAborted()
    next.episodes = replace(reviewed)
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
