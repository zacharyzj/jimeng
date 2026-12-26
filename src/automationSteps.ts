import type { WorkflowContext, WorkflowRequest } from './automationTypes.ts'
import { api, type Connections } from './api.ts'
import { bindMissingVoices } from './autoCast.ts'
import { attributeLines, soundEvidence } from './directorReview.ts'
import { imageSteps, inspectTake, perform, steps, type Step } from './generate.ts'
import { inImageScope, planImages } from './imagePlan.ts'
import { assess, receipt, snapshot } from './localTake.ts'
import {
  comfyVideoIssue,
  h3Model,
  mediaAgent,
  mediaReady,
  shotVideoAgent,
  wanLabel,
  wanSoundModel,
} from './media.ts'
import { hasBody, record } from './project.ts'
import { voiceIssue } from './shotTimeline.ts'
import { playable } from './sound.ts'
import { drawStoryFrame } from './storyFrames.ts'
import type { Episode, Project, Shot } from './types.ts'
import { videoModelFor } from './videoPlan.ts'
import { canReview } from './videoReview.ts'
import { isPreview } from './videoSource.ts'
import { prepareEpisodeVoices } from './voiceFirst.ts'
import { parseDialogue, type DialogueLine } from './voiceTurns.ts'
import { hasVisibleSpeech, soundIssue } from './wanSound.ts'

function targets(ep: Episode, shot?: number) {
  return shot === undefined ? ep.shots.map((_, pos) => pos) : [shot - 1]
}

function needsRender(p: Project, s: Shot) {
  return !!s.pendingRun || !s.video || (isPreview(s) && shotVideoAgent(p, s).provider !== 'demo')
}

// Filling an absent frame or dub on finished footage can invalidate its video,
// timing, postprocess or receipt. Existing clips stay untouched even in batches.
function canPrepare(s:Shot) {
  return !s.pendingRun && !s.videoReceipt && !s.synced && !s.processed && !s.lastApproved && !s.alternative && (!s.video || isPreview(s))
}

function needsAnalysis(p: Project, episode: number) {
  return !!p.stale || !p.assets.some((a) => inImageScope(a, { kind: 'episode', episode }))
}

// A CLI logged into a subscription can still transmit project content. This
// test runs in the desktop process before dispatch, never in the MCP client.
export function stepUsesExternal(p: Project, r: WorkflowRequest) {
  const ep = p.episodes[r.episode - 1]
  if (!ep) return true
  const director = p.agents.director !== 'demo'
  const externalImage = !['comfyui', 'demo'].includes(mediaAgent(p, 'image').provider)
  const shots = targets(ep, r.shot).map((i) => ep.shots[i])
  if (shots.some((s) => !s)) return true
  switch (r.action) {
    case 'generate_script':
      return !hasBody(ep) && p.agents.writer !== 'demo'
    case 'generate_storyboard':
      return !ep.shots.length && director
    case 'generate_assets': {
      const analyze = needsAnalysis(p, r.episode)
      return (
        (analyze && p.agents.analyst !== 'demo') ||
        (externalImage &&
          (analyze ||
            planImages(p.assets, { kind: 'episode', episode: r.episode }, 'single').some((u) => !u.reuse)))
      )
    }
    case 'generate_frames':
      return externalImage && shots.some((s) => canPrepare(s) && (!s.firstFrame || !s.keyFrame))
    case 'generate_voice':
      return director && shots.some((s) => canPrepare(s) && !s.dubbing && parseDialogue(s.dialogue, s.characters).length)
    case 'generate_video':
    case 'repair_shot':
      return shots.some((s) => {
        if (r.action === 'generate_video' && !needsRender(p, s)) return false
        const provider = s.pendingRun ? 'comfyui' : shotVideoAgent(p, s).provider
        return provider !== 'demo' && (director || provider !== 'comfyui')
      })
    case 'review_shot':
      return canReview(p) && shots.some((s) => !!s.video && !isPreview(s))
    case 'generate_audio':
    case 'export_episode':
      return false
    case 'postprocess':
      return !!r.effects?.includes('lipsync') && director
    default:
      return true
  }
}

function withShots(p: Project, index: number, shots: Shot[]): Project {
  return { ...p, episodes: p.episodes.map((e, i) => (i === index ? { ...e, shots } : e)) }
}
function replace(p: Project, index: number, pos: number, s: Shot) {
  const shots = p.episodes[index].shots.slice()
  shots[pos] = s
  return withShots(p, index, shots)
}

async function writeStory(p: Project, ctx: WorkflowContext, index: number) {
  const { signal, request: r } = ctx,
    story = r.action === 'generate_storyboard'
  const ep = p.episodes[index]
  if (story ? ep.shots.length : hasBody(ep)) {
    ctx.note(story ? '已有分镜，已保留。' : '已有正文，已保留。')
    return p
  }
  if (story && !hasBody(ep)) throw Error('请先完成本集正文。')
  if (
    !story &&
    !ep.outline.trim() &&
    p.episodes.every((e) => !e.outline.trim() && !hasBody(e) && !e.shots.length)
  ) {
    if (p.agents.writer !== 'demo' && !p.prompt.trim() && !p.references.length && !r.instruction?.trim())
      throw Error('请先填写创作构想或剧本提示。')
    const [outline] = steps(p, 'outline', index)
    ctx.progress(outline.label)
    const draft = await perform(p, outline, r.instruction ?? '', signal)
    // Only fill blank headings. An agent cannot rename an existing project.
    p = record(
      {
        ...draft,
        title: p.title.trim() || draft.title,
        versions: p.versions,
        episodes: draft.episodes.map((e, i) => ({ ...e, title: p.episodes[i].title.trim() || e.title })),
      },
      outline.label,
    )
    await ctx.checkpoint(p, 'outline', outline.label)
  }
  const [step] = steps(p, story ? 'shots' : 'body', index)
  ctx.progress(step.label)
  p = await perform(p, step, r.instruction ?? '', signal, {
    onStoryboard(_, n, total) {
      ctx.progress('分镜审查 · ' + n + ' / ' + total)
    },
  })
  if (story) {
    const shots = p.episodes[index].shots
    const limited = shots.filter((s) => s.audit?.limitation).length
    ctx.note('分镜 ' + shots.length + ' 镜' + (limited ? '，其中 ' + limited + ' 镜只完成本机预检。' : '。'))
  }
  await ctx.checkpoint(p, step.action + ':' + index, step.label)
  return p
}

async function imageReferences(ctx: WorkflowContext, p: Project) {
  if (mediaAgent(p, 'image').provider !== 'custom') return false
  return (
    (ctx.connections ?? (await api<Connections>('status', {}, ctx.signal))).media?.customImage?.references ===
    true
  )
}

async function generateAssets(p: Project, ctx: WorkflowContext, index: number) {
  const { signal, request: r } = ctx
  const episode = r.episode
  const key = 'analysis:' + index
  if (needsAnalysis(p, episode) && !ctx.done(key)) {
    if (!hasBody(p.episodes[index])) throw Error('本集没有可供分析的正文。')
    // Keep asset IDs, descriptions, artwork and voice bindings in other
    // episodes. Add only the newly discovered appearances and designs.
    const [step] = steps(p, 'analyze', index)
    ctx.progress('分析本集角色、道具与场景')
    const fresh = await perform(
      { ...p, episodes: [p.episodes[index]], assets: [] },
      { ...step, index: 0 },
      r.instruction ?? '',
      signal,
    )
    const assets = p.assets.slice()
    for (const a of fresh.assets) {
      const pos = assets.findIndex(
        (old) =>
          old.kind === a.kind && old.name.trim() === a.name.trim() && old.variant.trim() === a.variant.trim(),
      )
      if (pos < 0) assets.push({ ...a, episodes: [episode] })
      else if (!inImageScope(assets[pos], { kind: 'episode', episode }))
        assets[pos] = { ...assets[pos], episodes: [...assets[pos].episodes, episode].sort((a, b) => a - b) }
    }
    if (!assets.length) throw Error('本集未分析出角色、场景或道具。')
    p = { ...p, assets }
    if (p.stale) ctx.note('正文曾变更，已保留既有设计，仅补充本集新资产。')
    await ctx.checkpoint(p, key, '已补充本集资产清单')
  }
  const jobs = imageSteps(p, index, planImages(p.assets, { kind: 'episode', episode }, 'single'))
  if (!jobs.length) ctx.note('本集已有资产图，已保留。')
  const customImageReferences = jobs.some((j) => !j.unit?.reuse) && (await imageReferences(ctx, p))
  for (const job of jobs) {
    signal.throwIfAborted()
    ctx.progress(job.label)
    p = await perform(p, job, r.instruction ?? '', signal, { customImageReferences })
    await ctx.checkpoint(p, 'asset:' + job.id, job.label)
  }
  return p
}

async function generateVoice(p: Project, ctx: WorkflowContext, index: number, positions: number[]) {
  const ep = p.episodes[index]
  const positionsToDub = new Map<number,DialogueLine[]|undefined>()
  for (const i of positions) {
    const s = ep.shots[i]
    if (!canPrepare(s)) continue
    const issue = voiceIssue(p, s)
    if (issue) throw Error('镜头 ' + (i + 1) + ' · ' + issue)
    if (s.dubbing || !parseDialogue(s.dialogue, s.characters).length) continue
    positionsToDub.set(i,undefined)
  }
  if (!positionsToDub.size) {
    ctx.note('没有待补录的对白，已有正式视频或待找回任务的镜头不改动。')
    return p
  }
  const status = await api<{ align?: { ready: boolean } }>('sound-status', {}, ctx.signal)
  if (ctx.request.autoCast) {
    const cast:DialogueLine[]=[]
    for(const i of positionsToDub.keys()){
      ctx.signal.throwIfAborted()
      const s=ep.shots[i]
      ctx.progress('镜头 '+(i+1)+' · 为未绑定角色匹配千问预设')
      const attributed=await attributeLines(p,s,parseDialogue(s.dialogue,s.characters,true),ctx.signal)
      positionsToDub.set(i,attributed)
      cast.push(...attributed)
    }
    const updated=bindMissingVoices(p,cast,ctx.note)
    if(updated!==p){
      p=updated
      await ctx.checkpoint(p,'cast:'+index,'已绑定缺失的角色音色')
    }
  }
  await prepareEpisodeVoices(
    p,
    ep,
    ctx.signal,
    !!status.align?.ready,
    ctx.progress,
    async (shots, i) => {
      p = withShots(p, index, shots)
      await ctx.checkpoint(
        p,
        'voice:' + shots[i].id,
        '已保存镜头 ' + (i + 1) + ' 配音 · ' + shots[i].seconds + ' 秒',
      )
    },
    true,
    positionsToDub,
  )
  return p
}

async function generateFrames(p: Project, ctx: WorkflowContext, index: number, positions: number[]) {
  const { signal, request: r } = ctx
  let references: boolean | undefined
  for (const pos of positions) {
    let shot = p.episodes[index].shots[pos]
    if (!canPrepare(shot) || (shot.firstFrame && shot.keyFrame)) continue
    for (const kind of ['first', 'key'] as const) {
      if (kind === 'first' ? shot.firstFrame : shot.keyFrame) continue
      signal.throwIfAborted()
      const label = '镜头 ' + (pos + 1) + (kind === 'first' ? ' · 首帧' : ' · 关键帧')
      ctx.progress(label)
      references ??= await imageReferences(ctx, p)
      const image = await drawStoryFrame(p, index, shot, kind, signal, references, r.instruction)
      signal.throwIfAborted()
      shot =
        kind === 'first'
          ? {
              ...shot,
              firstFrame: image,
              frameReview: undefined,
              storyFirst: true,
              autoFrameKey: undefined,
              framesOutdated: !!shot.keyFrame,
              videoOutdated: !!shot.video,
            }
          : { ...shot, keyFrame: image, framesOutdated: undefined }
      p = replace(p, index, pos, shot)
      await ctx.checkpoint(p, kind + ':' + shot.id, label)
    }
  }
  if (references === undefined) ctx.note('没有待补画的分镜图，已有正式视频或待找回任务的镜头不改动。')
  return p
}

function verdict(s: Shot) {
  if (isPreview(s)) return '离线预演，不能作为正式成片验收'
  if (s.takeState === 'approved') return '抽帧审查通过'
  const summary = s.quality?.review?.summary || s.quality?.warnings[0] || s.timing?.detail
  return (s.takeState === 'rejected' ? '未通过' : '待核验') + (summary ? ' · ' + summary : '')
}

async function review(
  p: Project,
  ctx: WorkflowContext,
  index: number,
  pos: number,
  label: string,
  key: string,
) {
  const ep = p.episodes[index]
  const s = ep.shots[pos]
  const video = playable(s)
  if (!video) throw Error(label + ' 缺少视频，请先生成。')
  if (s.pendingRun) throw Error(label + ' 有未找回的视频，请先确认原任务。')
  const vision = canReview(p) && !isPreview(s)
  const { shot } = await inspectTake(p, ep, pos, { ...s, video }, vision, ctx.signal, {
    onStage: (stage) => ctx.progress(label + (stage === 'review' ? ' · 导演复核' : ' · 本机抽帧质检')),
  })
  const audio = await soundEvidence(ep, pos)
  ctx.signal.throwIfAborted()
  const quality = shot.quality!
  const warnings = [...quality.warnings, ...audio.issues]
  if (s.videoOutdated) warnings.push('分镜已变化，请更新视频。')
  // A failed or unavailable new visual check cannot clear an earlier rejection.
  const unresolved=s.quality?.review?.verdict==='reject' && quality.review?.verdict!=='pass' && quality.review?.verdict!=='reject'
  const checked: Shot = { ...s, cues: shot.cues, quality: { ...quality, warnings,review:unresolved?s.quality?.review:quality.review } }
  checked.takeState = assess(checked, vision)
  if (!vision) ctx.note(label + ' · 本次只检查技术指标，未执行视觉复核。')
  ctx.note(label + ' · ' + verdict(checked))
  p = replace(p, index, pos, checked)
  await ctx.checkpoint(p, key, label + ' · 已复核')
  return p
}

function videoStep(
  p: Project,
  ctx: WorkflowContext,
  s: Shot,
  index: number,
  label: string,
  connections?: Connections,
): Step {
  const agent = shotVideoAgent(p, s)
  const step: Step = { action: 'video', index, id: s.id, label }
  if (s.pendingRun) return { ...step, recover: true }
  if (agent.provider === 'demo') {
    if (s.video && !isPreview(s)) throw Error(label + ' · 离线预演不能替换正式视频。')
    return step
  }
  if (agent.provider !== 'comfyui')
    throw Error(label + ' · 自动任务只支持本机 ComfyUI 或离线预演，请在桌面端确认云视频的提交和费用。')
  if (!Number.isInteger(s.seconds) || s.seconds < 3 || s.seconds > 5)
    throw Error(label + ' · 本机模型单镜支持 3 至 5 秒，请先调整分镜。')
  const state = connections?.media?.comfyui
  if (!state?.localRuns)
    throw Error(label + ' · 本机视频任务回执未就绪，为防止重复提交，已暂停生成。请检查 ComfyUI 和桌面服务。')
  const model = videoModelFor(p, s, state)
  if (!mediaReady({ ...agent, model }, 'video', connections))
    throw Error(label + ' · ' + comfyVideoIssue(state, model, agent.lightx2v))
  if (model === wanSoundModel.id) {
    const error = soundIssue(s, p.ratio, state.videos?.[model]?.wanDeltas)
    if (error) throw Error(label + ' · ' + error)
  }
  const vision = canReview(p)
  const frameMetrics = !!connections?.media?.frameInspector
  const h3 = model === h3Model.id
  const h3Audio = h3 && p.h3Audio !== false && !!s.dubbing?.audio?.size && hasVisibleSpeech(s)
  if (h3Audio && !state.videos?.[model]?.h3Audio)
    throw Error(label + ' · 已要求 H3 配音引导，当前服务不支持。请检查服务或在项目中关闭配音引导。')
  return {
    ...step,
    durable: true,
    localModel: model,
    vision,
    autoTiming: s.autoTiming !== false,
    frameCheck: vision || frameMetrics,
    frameMetrics,
    h3Audio,
    h3Continuity: h3 && p.h3Continuity !== false,
    autoRework:
      ctx.request.action === 'generate_video' &&
      (ctx.request.maxRetries === undefined ? p.wanRework !== false : ctx.request.maxRetries === 1),
  }
}

async function render(p: Project, ctx: WorkflowContext, index: number, positions: number[]) {
  const { signal, request: r } = ctx
  const repair = r.action === 'repair_shot'
  if (repair && (r.shot === undefined || !r.overwrite)) throw Error('单镜返工需要指定镜头并明确允许替换。')
  let connections = ctx.connections
  const jobs: { step: Step; key: string; pos: number }[] = []
  for (const pos of positions) {
    const s = p.episodes[index].shots[pos]
    const key = r.action + ':' + s.id
    if (ctx.done(key) || (!repair && !needsRender(p, s))) continue
    const label = '镜头 ' + (pos + 1)
    if (repair && !s.video) throw Error(label + ' · 本镜没有可供返工的视频，请先生成。')
    if (!s.pendingRun && shotVideoAgent(p, s).provider === 'comfyui')
      connections ??= await api<Connections>('status', {}, signal)
    jobs.push({ step: videoStep(p, ctx, s, index, label, connections), pos, key })
  }
  if (!jobs.length) ctx.note('选中镜头已有视频，未重复生成。')
  for (const { pos, key, step } of jobs) {
    signal.throwIfAborted()
    const s = p.episodes[index].shots[pos]
    const { label } = step
    const active = new Set<string>()
    if (s.pendingRun) active.add(s.pendingRun.id)
    const stages = {
      director: '导演编写视频提示词',
      frame: '合成首帧',
      frameCheck: '检查首帧',
      reframe: '重构首帧',
      video: step.recover ? '找回本机任务' : '生成视频',
      quality: '抽帧质检',
      review: '导演复核',
      timing: '口型校准',
    }
    const note = repair ? r.instruction?.trim() || s.quality?.review?.suggestion || '' : (r.instruction ?? '')
    const started = Date.now()
    ctx.progress(label + ' · ' + stages.video)
    const next = await perform(p, step, note, signal, {
      onStage(stage) {
        ctx.progress(label + ' · ' + stages[stage])
      },
      onFrameCheck(report) {
        ctx.note(label + ' · 首帧检查 · ' + report.summary)
      },
      async onLocalRun(pending) {
        const run = pending.pendingRun!
        const description =
          label +
          ' · ' +
          wanLabel(run.model) +
          ' · ' +
          run.resolution +
          ' · 种子 ' +
          run.seed +
          (run.attempt ? ' · 返工 ' + run.reason : '')
        ctx.note(description)
        // Save the receipt ID *before* submission. Interrupted jobs must fetch
        // this ID, never enqueue another task on a retry.
        await ctx.save(replace(p, index, pos, pending), description)
        active.add(run.id)
      },
    })
    const result = next.episodes[index].shots[pos]
    // Real local takes use acceptTake, which keeps the prior take and any
    // approved version. The preview path lacks that history.
    p =
      repair && isPreview(s) && !result.alternative
        ? replace(next, index, pos, { ...result, alternative: snapshot(s) })
        : next
    const kept = !!s.video && result.video === s.video
    const summary = kept ? '候选片已保存，仍沿用原片' : verdict(result)
    ctx.note(label + ' · ' + Math.round((Date.now() - started) / 1000) + ' 秒 · ' + summary)
    try {
      await ctx.checkpoint(p, key, label + ' · ' + summary)
    } finally {
      // A pause is raised just after the durable checkpoint. Never release
      // the only copy of a video when the project write itself failed.
      if (ctx.done(key)) {
        for (const id of active)
          await receipt(id, 'ack').catch(() => ctx.note(label + ' · 视频已保存，本机缓存未确认释放。'))
      }
    }
  }
  return p
}

export async function runSteps(p: Project, ctx: WorkflowContext): Promise<Project> {
  ctx.signal.throwIfAborted()
  const { request: r } = ctx
  if (p.id !== r.projectId) throw Error('任务与当前项目不匹配。')
  const index = r.episode - 1
  const ep = p.episodes[index]
  if (!ep) throw Error('找不到指定集。')
  if (r.shot !== undefined) {
    if (['generate_script', 'generate_assets', 'generate_storyboard'].includes(r.action))
      throw Error('该步骤只能按集执行。')
    if (!ep.shots[r.shot - 1]) throw Error('找不到指定的镜头。')
  }
  if (r.action === 'generate_script' || r.action === 'generate_storyboard') return writeStory(p, ctx, index)
  if (r.action === 'generate_assets') return generateAssets(p, ctx, index)
  if (!ep.shots.length) throw Error('请先生成本集分镜。')
  const positions = targets(ep, r.shot)
  switch (r.action) {
    case 'generate_voice':
      return generateVoice(p, ctx, index, positions)
    case 'generate_frames':
      return generateFrames(p, ctx, index, positions)
    case 'generate_video':
    case 'repair_shot':
      return render(p, ctx, index, positions)
    case 'review_shot':
      for (const pos of positions) {
        const key = 'review:' + ep.shots[pos].id
        if (!ctx.done(key)) p = await review(p, ctx, index, pos, '镜头 ' + (pos + 1), key)
      }
      return p
    default:
      throw Error('不支持该制作步骤。')
  }
}
