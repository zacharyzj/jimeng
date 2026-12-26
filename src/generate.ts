import { activeAmbience, addAmbience } from './shotAmbience.ts'
import {
  acceptTake,
  assess,
  blobKey,
  changeTake,
  newSeed,
  receipt,
  reworkReason,
  lipRepair,
  shotKey,
  snapshot,
  type RenderRun,
} from './localTake.ts'
import { prepareVoiceForVideo, shotTimeline } from './shotTimeline.ts'
import { h3ContinueFrame } from './h3Continuity.ts'
import { physicalCue } from './physicalContinuity.ts'
import { performedMotion, voiceStages } from './voiceDirection.ts'
import { boundarySheet } from './videoQuality.ts'
import { api, message } from './api.ts'
import { renderCloudVideo } from './cloudVideo.ts'
import type { CloudJob, CustomVideoSettings } from './customVideo.ts'
import { planFrame } from './autoFrame.ts'
import { checkBeforeVideo, frameRecomposition, frameProof, inspectCandidate } from './firstFrameReview.ts'
import { frameInputs } from './faceCard.ts'
import { videoContext } from './shotDesign.ts'
import { directVideo, directionKey, type VideoDirection } from './videoDirector.ts'
import { inspectVideo } from './videoQuality.ts'
import { auditStoryboard } from './directorReview.ts'
import { calibrateShot, wanSpeechCue } from './lipTiming.ts'
import { canReview, reviewVideo, type VideoQuality } from './videoReview.ts'
import { planVideos, videoJob } from './videoPlan.ts'
import { demoResult } from './demo.ts'
import { readDataURL } from './importFiles.ts'
import { previewImage, previewVideo } from './preview.ts'
import { buildPrompt, imagePrompt, parseResult, videoPrompt } from './skills.ts'
import { hasBody, record } from './project.ts'
import { previousMotion, continuityFrames, screenSpeech, wanInputs } from './wanSound.ts'
import {
  h3Model,
  wanSoundModel,
  mediaAgent,
  shotVideoAgent,
  usesLocalVideo,
  comfyVideoModels,
  wanAcceleration,
  supportsLightX2V,
} from './media.ts'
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
  autoTiming?: boolean
  previewFrame?: boolean
  frameCheck?: boolean
  frameMetrics?: boolean
  durable?: boolean
  recover?: boolean
  localSeed?: number
  localModel?: string
  h3Audio?: boolean
  h3Continuity?: boolean
  autoRework?: boolean
  cloudJob?: CloudJob
}
type GenerationHooks = {
  customImageReferences?: boolean
  customVideo?: CustomVideoSettings
  onCloudTask?: (job: CloudJob) => void
  onFrameCheck?: (report: import('./firstFrameReview.ts').FirstFrameReport) => void
  onStage?: (
    stage: 'frameCheck' | 'reframe' | 'director' | 'frame' | 'video' | 'quality' | 'review' | 'timing',
  ) => void
  onDirection?: (direction: VideoDirection) => void
  onFrame?: (frame: string, key: string) => void
  confirmFrame?: (frame: string, direction: VideoDirection) => Promise<'use' | 'redo'>
  onLocalRun?: (s: Shot) => Promise<void>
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
export function providerFor(p: Project, action: Action, step?: Step): Provider | MediaProvider {
  if (action === 'video' && step) {
    if (step.recover) return 'comfyui'
    return shotVideoAgent(
      p,
      p.episodes[step.index]?.shots.find((s) => s.id === step.id),
    ).provider
  }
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
  const { images, notes } = await frameInputs(picked.map(visualRef), picked, p.portrait, signal)
  const refs = await mediaRefs(images)
  signal.throwIfAborted()
  const frame = await api(
    'image',
    {
      provider: 'comfyui',
      model: 'flux-2-klein-4b',
      ratio: p.ratio,
      prompt: [prompt, ...notes].join('\n'),
      refs,
    },
    signal,
  )
  signal.throwIfAborted()
  if (!/^data:image\/png;base64,\S/.test(frame)) throw Error('没有收到可用的剧情首帧图片。')
  return frame
}

// The desktop render path and a later review of an existing take must apply
// identical evidence requirements. A review never submits a new render.
export async function inspectTake(
  p: Project,
  episode: Project['episodes'][number],
  pos: number,
  rendered: Shot,
  vision: boolean,
  signal: AbortSignal,
  hooks?: Pick<GenerationHooks, 'onStage' | 'onRendered'>,
) {
  if (!rendered.video) throw Error('本镜缺少视频，无法复核。')
  await hooks?.onStage?.('quality')
  const { report, sheet } = await inspectVideo(rendered.video, rendered, signal)
  signal.throwIfAborted()
  let quality: VideoQuality = report
  if (vision && sheet) {
    hooks?.onRendered?.({ ...rendered, quality })
    await hooks?.onStage?.('review')
    try {
      const prev = episode.shots[pos - 1]
      const evidence = await boundarySheet(prev, rendered, signal)
      const review = await reviewVideo(p, { ...rendered, quality }, sheet, signal, evidence, prev)
      if (review.observed?.length)
        rendered = {
          ...rendered,
          cues: [...(rendered.cues ?? []).filter((cue) => cue.source !== 'observed'), ...review.observed],
        }
      const missingEvidence =
        !!(
          prev?.video &&
          (prev.videoOutdated ||
            (prev.takeState && prev.takeState !== 'approved') ||
            prev.videoSource === 'demo' ||
            !evidence)
        ) ||
        (!evidence && !!(rendered.cues?.length || (rendered.dubbing && !rendered.dubbing.narration)))
      quality = {
        ...quality,
        review: missingEvidence && review.verdict === 'pass' ? { ...review, verdict: 'uncertain' } : review,
      }
    } catch (error) {
      signal.throwIfAborted()
      quality = {
        ...quality,
        warnings: [...quality.warnings, '导演看图复核失败，已保留视频。' + message(error)],
      }
    }
  }
  rendered = { ...rendered, quality }
  return { shot: rendered, sheet, report }
}

async function produce(
  p: Project,
  step: Step,
  instruction: string,
  signal: AbortSignal,
  hooks?: GenerationHooks,
): Promise<Partial<Project>> {
  const { action, index, id } = step
  const provider = providerFor(p, action, step)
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
    const original = episode?.shots[pos]
    if (!original) throw Error('找不到本次生成的镜头，请重新选择。')
    if (original.pendingRun && !step.recover) throw Error('本镜已有本机任务，请先找回原任务。')
    const recovered = step.recover ? original.pendingRun : undefined
    if (step.recover && !recovered) throw Error('没有待找回的本机任务。')
    const agent = shotVideoAgent(p, original)
    if (!recovered && provider === 'comfyui') {
      // A confirmed tier takes priority over the legacy optional action router.
      if (step.localModel && !p.mediaAgents?.premiumVideo && !original.tierOverride) {
        agent.model = step.localModel
        if (!supportsLightX2V(agent)) delete agent.lightx2v
      }
      const model = comfyVideoModels.find((m) => m.id === (agent.model || comfyVideoModels[0].id))
      if (!model || !model.resolutions.includes(agent.resolution || '480p'))
        throw Error('本镜模型或分辨率不受支持，请检查分级设置。')
    }
    if (step.cloudJob && provider !== 'customVideo')
      throw Error('本镜仍有关联的自定义视频任务，请先核对服务设置。')
    const prepared =
      provider === 'comfyui' && !recovered ? await prepareVoiceForVideo(p, original, signal) : original
    const shot = recovered
      ? prepared
      : { ...prepared, cues: prepared.cues?.filter((c) => c.source === 'plan') }
    const sampling = wanAcceleration(agent, 'video', shot)
    const cloud = provider === 'customVideo' ? hooks?.customVideo : undefined
    if (provider === 'customVideo' && !cloud) throw Error('请先配置自定义视频 API。')
    if (provider !== 'comfyui' && provider !== 'gemini' && provider !== 'demo' && provider !== 'customVideo')
      throw Error('所选服务不支持视频生成。')
    const framed = provider === 'comfyui' || cloud?.mode === 'image'
    let source: Shot = { ...shot, direction: undefined, draftDirection: undefined }
    let video: Blob
    let videoWanCue: string | undefined
    let videoWanEnd: boolean | undefined
    let controls: Awaited<ReturnType<typeof wanInputs>> | undefined
    let prompt = ''
    let continued = false
    let run = recovered
    let submit: ((reason?: string) => Promise<Blob>) | undefined
    let base = original
    if (!recovered && provider === 'comfyui' && agent.model === wanSoundModel.id) {
      controls = await wanInputs(shot, episode.shots[pos - 1], p.ratio, signal)
    }
    let h3Speech: string | undefined
    if (!recovered && provider === 'comfyui' && agent.model === h3Model.id && step.h3Audio) {
      h3Speech = await screenSpeech(shot)
      signal.throwIfAborted()
      if (!h3Speech) throw Error('当前镜头的画内配音已变更，请核对配音或关闭 H3 配音引导。')
    }
    const render = async (request: { job: CloudJob } | { prompt: string; frame?: string }) => {
      if (!cloud) throw Error('视频服务已变动，请重新选择。')
      const { data, job } = await renderCloudVideo(p, shot, cloud, signal, request, hooks?.onCloudTask)
      source = { ...source, videoReceipt: job.token, seconds: job.seconds }
      return videoBlob(data)
    }
    if (recovered) {
      await hooks?.onStage?.('video')
      const status = await receipt(recovered.id, 'fetch', signal)
      if (status.state !== 'done' || !status.video)
        throw Error(status.detail || '原任务尚未完成，未重新投递。')
      run = { ...recovered, recipe: status.recipe }
      video = await videoBlob(status.video)
      source.direction = run.direction
      step = { ...step, vision: run.vision && run.director === p.agents.director, autoTiming: run.autoTiming }
    } else if (step.cloudJob) {
      await hooks?.onStage?.('video')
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
          if (p.agents.director !== 'demo') await hooks?.onStage?.('director')
          source.direction = await directVideo(p, visible, designs, instruction, signal)
          signal.throwIfAborted()
          hooks?.onDirection?.(source.direction)
        }
      }
      let refs: Reference[]
      if (framed) {
        let frame = shot.firstFrame
        const userLocked = !!shot.firstFrame && shot.autoFrameKey === undefined && !shot.storyFirst
        const canRedraw = !cloud && !userLocked
        const plan = planFrame(p, visible, instruction, designs, source.direction)
        if (!cloud && agent.model === h3Model.id && step.h3Continuity) {
          const tail = await h3ContinueFrame(shot, episode.shots[pos - 1], signal)
          if (tail) {
            frame = await readDataURL(tail)
            signal.throwIfAborted()
            continued = true
          }
        }
        let redraw =
          !frame ||
          (!continued && !cloud && shot.autoFrameKey !== undefined && plan.key !== shot.autoFrameKey)
        let changedFrame = false
        let reviewPrompt = plan.prompt
        const draw = async (prompt: string, retry: boolean, picked = plan.picked) => {
          reviewPrompt = prompt
          await hooks?.onStage?.(retry ? 'reframe' : 'frame')
          const prepared = await composeFrame(p, prompt, picked, signal)
          signal.throwIfAborted()
          changedFrame = true
          continued = false
          return prepared
        }
        for (;;) {
          if (!frame || redraw) frame = await draw(plan.prompt, false)
          signal.throwIfAborted()
          if (step.frameCheck) {
            const vision = !!step.vision && canReview(p)
            const checked = await checkBeforeVideo({
              initial: frame,
              signal,
              async review(candidate, attempts) {
                await hooks?.onStage?.('frameCheck')
                const evidence = await frameProof(candidate, step.frameMetrics !== false, vision, signal)
                return inspectCandidate(
                  p,
                  visible,
                  agent.resolution || (cloud ? '' : '480p'),
                  reviewPrompt,
                  candidate,
                  evidence,
                  vision,
                  attempts,
                  signal,
                )
              },
              onReport: hooks?.onFrameCheck,
              redraw: canRedraw
                ? (report) => {
                    const next = frameRecomposition(plan, report, visible)
                    return draw(next.prompt, true, next.picked)
                  }
                : undefined,
            })
            frame = checked.image
            source.frameReview = checked.report
          }
          if (!step.previewFrame || !canRedraw || (shot.storyFirst && !changedFrame && !continued)) break
          if (!hooks?.confirmFrame) throw Error('缺少首帧确认窗口，已停止提交视频。')
          const choice = await hooks.confirmFrame(frame, source.direction!)
          signal.throwIfAborted()
          if (choice === 'use') break
          redraw = true
        }
        if (changedFrame) {
          source = {
            ...source,
            firstFrame: frame,
            autoFrameKey: plan.key,
            storyFirst: undefined,
            framesOutdated: !!shot.keyFrame,
            frameReview: step.frameCheck ? source.frameReview : undefined,
          }
          // Only an accepted frame can replace the last one on disk.
          hooks?.onFrame?.(frame, plan.key)
          signal.throwIfAborted()
        }
        refs = [{ type: 'image', name: '镜头首帧', data: frame }]
        if (provider === 'comfyui' && supportsLightX2V(agent) && shot.wanEndFrame) {
          refs.push({ type: 'image', name: '指定尾帧', data: shot.wanEndFrame })
          videoWanEnd = true
        }
        prompt = source.direction!.motion
        if (provider === 'comfyui' && step.frameCheck && !shot.videoPrompt?.trim()) {
          prompt = [prompt, physicalCue(visible, undefined, source.frameReview?.summary)]
            .filter(Boolean)
            .join(' ')
        }
        if (provider === 'comfyui' && agent.model === h3Model.id && (continued || voiceStages(shot))) {
          const plan = performedMotion(shot, prompt, continued)
          prompt = plan.prompt
          videoWanCue = plan.cue || undefined
        } else if (provider === 'comfyui' && (!controls || controls.speech) && shot.dubbing) {
          videoWanCue = (await wanSpeechCue(shot, !!controls)) || undefined
          if (videoWanCue) prompt = controls ? videoWanCue + ' ' + prompt : prompt + ' ' + videoWanCue
        }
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
      await hooks?.onStage?.('video')
      signal.throwIfAborted()
      refs = await mediaRefs(refs)
      signal.throwIfAborted()
      if (provider === 'comfyui' && step.durable && hooks?.onLocalRun) {
        const seed = step.localSeed ?? newSeed()
        const prev = episode.shots[pos - 1]
        submit = async (reason) => {
          const previousId = run?.id
          const id = crypto.randomUUID()
          const v = controls
            ? {
                speech: !!controls.speech,
                pose: !!controls.pose,
                motion: !!controls.motion,
                speechStrength: controls.speechStrength,
                poseStrength: controls.poseStrength,
              }
            : undefined
          run = {
            id,
            seed,
            model: agent.model || 'wan2.2-ti2v-5b',
            resolution: agent.resolution || '480p',
            prompt,
            ratio: p.ratio,
            seconds: shot.seconds,
            created: Date.now(),
            attempt: reason ? 1 : 0,
            reason,
            parent: previousId,
            sourceTake: continued
              ? prev?.renderRun?.id
              : v?.motion
                ? prev?.video === previousMotion(shot, prev)
                  ? prev?.renderRun?.id
                  : prev?.lastApproved?.renderRun?.id
                : undefined,
            inputKey: await shotKey(p, source),
            performance: shotTimeline(source),
            dialogue: source.dialogue,
            voice: source.dubbing?.voice,
            voiceVersion: source.dubbing?.voiceVersion,
            motionFrames: v?.motion ? continuityFrames(shot, prev) : undefined,
            voiceTurns: source.dubbing?.dialogue?.turns.map(({ name, voice, voiceVersion }) => ({
              name,
              voice,
              voiceVersion,
            })),
            dryHash: await blobKey(source.dubbing?.dry ?? source.dubbing?.audio),
            voiceDirection: source.voiceDirection,
            intonation: source.intonation,
            expectation: source.expectation,
            vision: !!step.vision,
            director: p.agents.director,
            autoTiming: (step.autoTiming ?? shot.autoTiming) !== false,
            direction: source.direction,
            lightx2v: sampling.lightx2v,
            end: videoWanEnd,
            cue: videoWanCue,
            controls: v,
            h3Continued: continued || undefined,
            h3Audio: agent.model === h3Model.id ? !!h3Speech : undefined,
          }
          await hooks.onLocalRun!({
            ...base,
            firstFrame: source.firstFrame,
            autoFrameKey: source.autoFrameKey,
            storyFirst: source.storyFirst,
            framesOutdated: source.framesOutdated,
            frameReview: source.frameReview,
            dubbing: source.dubbing,
            pendingRun: run,
          })
          signal.throwIfAborted()
          const result = await api(
            'video',
            {
              ...agent,
              ...sampling,
              s2v: controls,
              h3Speech,
              wanEnd: videoWanEnd,
              prompt,
              ratio: p.ratio,
              seconds: shot.seconds,
              refs,
              localRun: { id, seed },
            },
            signal,
          ).then(videoBlob)
          const status = await receipt(id, 'status', signal)
          run = { ...run, recipe: status.recipe }
          return result
        }
        video = await submit()
      } else
        video = cloud
          ? await render({ prompt, frame: refs[0]?.data })
          : await api(
              'video',
              {
                ...agent,
                ...sampling,
                ...(controls ? { s2v: controls } : {}),
                ...(h3Speech ? { h3Speech } : {}),
                ...(videoWanEnd ? { wanEnd: true } : {}),
                prompt,
                ratio: p.ratio,
                seconds: shot.seconds,
                refs,
              },
              signal,
            ).then(videoBlob)
    }
    const changed = !!(
      recovered &&
      (recovered.inputKey !== (await shotKey(p, original)) ||
        (recovered.sourceTake && recovered.sourceTake !== episode.shots[pos - 1]?.renderRun?.id))
    )
    for (;;) {
      let rendered: Shot = {
        ...source,
        video,
        videoSource: provider,
        videoLightx2v: sampling.lightx2v,
        videoS2V: controls
          ? {
              speech: !!controls.speech,
              pose: !!controls.pose,
              motion: !!controls.motion,
              speechStrength: controls.speechStrength,
              poseStrength: controls.poseStrength,
            }
          : undefined,
        videoWanCue,
        videoWanEnd,
        synced: undefined,
        timing: undefined,
        autoTiming: step.autoTiming ?? shot.autoTiming,
        timingVision: step.vision ?? shot.timingVision,
        lipSync: undefined,
        mouth: undefined,
        processed: undefined,
        videoOutdated: undefined,
        quality: undefined,
        renderRun: run,
        pendingRun: run,
        sourceTake: run?.sourceTake,
        takeState: run ? 'pending' : undefined,
        cues: shot.cues?.filter((c) => c.source === 'plan'),
        ...(run
          ? {
              videoSource: 'comfyui',
              videoS2V: run.controls,
              videoLightx2v: run.lightx2v,
              videoWanCue: run.cue,
              videoWanEnd: run.end,
            }
          : {}),
      }
      if (changed) {
        const replacement = {
          ...original,
          pendingRun: undefined,
          alternative: snapshot({ ...rendered, takeState: 'uncertain', videoOutdated: true }),
        }
        return {
          episodes: p.episodes.map((e, i) =>
            i === index ? { ...e, shots: changeTake(e.shots, pos, replacement) } : e,
          ),
        }
      }
      const cache = (s: Shot) =>
        hooks?.onRendered?.(
          run
            ? {
                ...base,
                firstFrame: source.firstFrame,
                autoFrameKey: source.autoFrameKey,
                storyFirst: source.storyFirst,
                framesOutdated: source.framesOutdated,
                frameReview: source.frameReview,
                dubbing: source.dubbing,
                pendingRun: run,
                alternative: snapshot(s),
              }
            : s,
        )
      signal.throwIfAborted()
      if (provider !== 'demo' && typeof document !== 'undefined') {
        // A slow or failed optional review must never cost a finished render.
        cache(rendered)
        const {
          shot: inspected,
          sheet,
          report,
        } = await inspectTake(p, episode, pos, rendered, !!step.vision, signal, {
          onStage: hooks?.onStage,
          onRendered: cache,
        })
        rendered = inspected
        if (rendered.autoTiming !== false) {
          cache(rendered)
          if (rendered.dubbing) await hooks?.onStage?.('timing')
          const timing = await calibrateShot(p, episode, pos, rendered, signal, {
            vision: rendered.timingVision,
            sheet,
            samples: report.samples,
          })
          signal.throwIfAborted()
          rendered = { ...rendered, timing }
        }
      }
      if (rendered.ambience) {
        const ep = { ...episode, shots: changeTake(episode.shots, pos, rendered) }
        if (!activeAmbience(ep, pos)) {
          try {
            rendered.ambience = (await addAmbience(ep, pos, signal, () => {})).shots[pos].ambience
          } catch {
            signal.throwIfAborted()
          }
        }
      }
      if (run) {
        rendered.takeState = assess(rendered, !!step.vision)
        const reason = step.autoRework && submit && !recovered ? reworkReason(rendered) : undefined
        base = acceptTake(base, rendered)
        if (reason && submit) {
          const fix = lipRepair(rendered)
          if (fix) {
            const plan = performedMotion(shot, source.direction!.motion, continued, fix.kind)
            prompt = plan.prompt
            videoWanCue = plan.cue
          } else if (controls && rendered.quality?.review?.issueKind === 'motion')
            controls = { ...controls, motion: undefined }
          else {
            const kind = rendered.quality?.review?.issueKind
            if (controls && kind === 'pose') controls = { ...controls, pose: undefined, poseStrength: 0 }
            const cue = physicalCue(
              shot,
              kind === 'identity' || kind === 'pose' ? kind : 'action',
              source.frameReview?.summary,
            )
            const extra = cue
              .split(/(?<=\.) /)
              .filter((part) => !prompt.includes(part))
              .join(' ')
            prompt = [
              prompt,
              extra,
              kind === 'action' &&
                'Show one unbroken action through contact to a clear final pose. Keep the subject and contact point in view, with natural acceleration and recoil.',
            ]
              .filter(Boolean)
              .join(' ')
          }
          await hooks?.onStage?.('video')
          video = await submit(reason)
          continue
        }
        rendered = base
      }
      const shots = changeTake(episode.shots, pos, rendered)
      return { episodes: p.episodes.map((e, i) => (i === index ? { ...e, shots } : e)) }
    }
  }
  if (provider === 'comfyui') throw Error('ComfyUI 仅支持生成图片和视频。')
  if (provider === 'custom') throw Error('自定义图片 API 仅支持生成图片。')
  if (provider === 'customVideo') throw Error('自定义视频 API 仅支持生成视频。')
  // Limit the prompt, parser and offline planner together. Keep the project's
  // preferred shot length intact when switching back to another video service.
  if (action === 'shots' && usesLocalVideo(p)) {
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
