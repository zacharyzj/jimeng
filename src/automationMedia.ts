import { api } from './api.ts'
import type { WorkflowContext, WorkflowEffect } from './automationTypes.ts'
import { exportEpisode, exportTake } from './cutExport.ts'
import { calibrateShot, timingPending } from './lipTiming.ts'
import { matchVoices, processVideo, reviewSync, syncVideo, type SpeakerMatch } from './mediaProcessing.ts'
import { activeAmbience, addAmbience } from './shotAmbience.ts'
import { prepareVoiceForVideo } from './shotTimeline.ts'
import {
  changePost,
  cleanEnhancement,
  faceSummary,
  lipDraft,
  lipSettings,
  postInput,
  postSettings,
  postSummary,
  skippedFaceRepair,
  type SoundStatus,
} from './sound.ts'
import { clipDuration } from './subtitles.ts'
import type { Project, Shot } from './types.ts'
import { parseDialogue } from './voiceTurns.ts'

const enhancements = {
  deflicker: '减闪',
  restoreFaces: 'KEEP 人脸修复',
  upscale: '超分',
  interpolate: '补帧',
}
const keys = Object.keys(enhancements) as (keyof typeof enhancements)[]

// Preserve earlier effects, but always reprocess from a clean base. Applying a
// second upscale or interpolating an interpolated clip compounds artifacts.
export function postPlan(s: Shot, effects: WorkflowEffect[], overwrite = false) {
  if (!effects.length) throw Error('请选择至少一项后期处理。')
  if (!s.video?.size || s.videoOutdated) throw Error('请先生成或更新本镜视频。')
  if (s.takeState === 'rejected' || s.takeState === 'pending' || exportTake(s) !== s)
    throw Error('本镜当前版本未通过审查，请先审片、返工或切回已通过的版本。')
  const settings = postSettings(s.processed)
  let process = false
  for (const effect of effects) {
    if (effect === 'lipsync') continue
    const key = effect === 'keep' ? 'restoreFaces' : effect
    if (overwrite || !settings[key]) process = true
    settings[key] = true
  }
  let sync = effects.includes('lipsync') && (!s.synced || overwrite || process)
  let skip = ''
  if (sync) {
    const pending = timingPending(s)
    if (
      pending?.state === 'waiting' ||
      (!s.dubbing && parseDialogue(s.dialogue, s.characters).some((l) => !l.offscreen))
    )
      throw Error('发现画内对白，请先生成并检查配音。')
    if (pending?.state === 'skipped' || !s.dubbing || s.dubbing.narration) {
      sync = false
      skip = '无画内对白，跳过口型。'
    }
  }
  // Existing pre-sync effects were baked onto the old sync. Rebuild them
  // from the raw video before a new sync, never feed the old lips back in.
  if (sync && s.processed && !cleanEnhancement(s)) process = true
  if (process && !sync && (s.lipSync?.afterPost || s.timing?.video))
    throw Error('增强将使现有口型或时间校准失效，请同时选择 lipsync。')
  return { settings, process, sync, skip }
}

async function enhance(
  p: Project,
  s: Shot,
  plan: ReturnType<typeof postPlan>,
  status: SoundStatus,
  ctx: WorkflowContext,
  label: string,
) {
  const { signal, progress, note } = ctx
  const { process, settings, sync } = plan
  const enabled = keys.filter((k) => settings[k])
  if (process) {
    const missing = enabled.filter((k) => !status.postprocess?.[k])
    if (missing.length) throw Error('本机后期组件未就绪：' + missing.map((k) => enhancements[k]).join('、'))
  }
  let match: SpeakerMatch | undefined
  if (sync) {
    if (!status.latentsync?.ready) throw Error(status.latentsync?.detail || '请先安装 LatentSync 1.6。')
    s = await prepareVoiceForVideo(p, s, signal)
    const dub = s.dubbing!
    if (dub.timeline?.some((cue) => cue.end > clipDuration(s) + 0.05))
      throw Error('对白时长超出视频，请调整配音或镜头节奏。')
    const turns = dub.dialogue?.turns
    if (turns?.length) {
      if (!status.latentsync.segmented) throw Error('请先更新 LatentSync 分段同步组件。')
      progress(label + ' · 导演确认说话人')
      match = await matchVoices(p, s, turns, signal)
      if (!match.segments.length) throw Error('未找到可靠的画内说话人，保留原视频。')
      if (match.skipped.length) note(label + ' · 未匹配口型：' + match.skipped.join('、'))
    } else if (s.characters.length > 1 && !s.mouth) {
      throw Error('多人镜头需要分段配音或已指定的说话人位置。')
    }
  }
  let base = cleanEnhancement(s)
  if (process) {
    progress(label + ' · ' + enabled.map((k) => enhancements[k]).join('、'))
    const post = await processVideo((sync ? s.video : postInput(s))!, settings, signal)
    if (post.faceReport) note(label + ' · ' + faceSummary(post.faceReport))
    if (skippedFaceRepair(post.faceReport) && enabled.length === 1) {
      if (!sync) return s
    } else {
      base = post
      note(label + ' · ' + postSummary(post))
    }
  }
  if (!sync) return { ...s, ...changePost(s, base) }
  const draft = lipDraft(s.lipSync)
  const timing = lipSettings(
    {
      ...draft,
      model: 'latentsync',
      ...(match ? { start: '', end: '' } : {}),
    },
    base?.seconds || s.quality?.duration || s.seconds,
  )
  if (timing.error) throw Error(timing.error)
  progress(label + ' · LatentSync 1.6')
  return syncVideo(p, s, signal, { timing: timing.value, match, base, mouth: match ? undefined : s.mouth })
}

export async function runMedia(p: Project, ctx: WorkflowContext): Promise<Project> {
  const { request, signal, progress, note } = ctx
  signal.throwIfAborted()
  const ei = request.episode - 1
  let ep = p.episodes[ei]
  if (!ep?.shots.length) throw Error('请先生成本集分镜。')
  const only = request.shot === undefined ? undefined : request.shot - 1
  if (only !== undefined && !ep.shots[only]) throw Error('找不到指定的镜头。')
  const indices = only === undefined ? ep.shots.map((_, i) => i) : [only]
  if (request.action === 'export_episode') {
    const key = 'export:' + request.episode + ':' + (request.shot ?? 'all')
    if (ctx.done(key)) return p
    for (const i of indices) {
      const selected = exportTake(ep.shots[i])
      const label = '镜头 ' + (i + 1)
      if (selected.videoOutdated || selected.takeState === 'pending' || selected.takeState === 'rejected')
        throw Error(label + ' 已过期或尚未通过，请先更新视频并审片。')
      if (selected !== ep.shots[i]) note(label + ' · 使用最近已通过的版本。')
      else if (selected.takeState === 'uncertain') note(label + ' · 审查结论待定。')
      if (selected.videoSource === 'demo') note(label + ' · 使用离线预演。')
    }
    progress('准备导出音轨与字幕')
    let last = -1
    const blob = await exportEpisode(
      p,
      ep,
      signal,
      (n) => {
        if (n !== last) progress('导出 · ' + n + '%')
        last = n
      },
      only,
      request.subtitles,
    )
    signal.throwIfAborted()
    const name = 'E' + request.episode + (request.shot ? '-S' + request.shot : '')
    await ctx.exportFile(blob, name + (blob.type.includes('webm') ? '.webm' : '.mp4'))
    await ctx.checkpoint(p, key, '已导出 ' + name)
    return p
  }
  let status: SoundStatus | undefined
  let changes = 0
  for (const index of indices) {
    signal.throwIfAborted()
    const s = ep.shots[index]
    const key = request.action + ':' + request.episode + ':' + s.id
    if (ctx.done(key)) continue
    const label = '第 ' + request.episode + ' 集 · 镜头 ' + (index + 1)
    async function commit(next: Shot, stage: string, info: string) {
      signal.throwIfAborted()
      ep = { ...ep, shots: ep.shots.map((shot, i) => (i === index ? next : shot)) }
      p = { ...p, episodes: p.episodes.map((episode, i) => (i === ei ? ep : episode)) }
      await ctx.checkpoint(p, stage, label + ' · ' + info)
      changes++
    }
    if (request.action === 'generate_audio') {
      if (!request.overwrite && activeAmbience(ep, index)) continue
      progress(label + ' · 合成环境音与音效')
      const { shots } = await addAmbience(ep, index, signal, () => {})
      await commit(shots[index], key, '环境音与音效')
      continue
    }
    if (request.action !== 'postprocess') throw Error('不支持的后期任务。')
    const syncKey = key + ':sync'
    let completed = s
    if (!ctx.done(syncKey)) {
      const plan = postPlan(s, request.effects ?? [], request.overwrite)
      if (plan.skip) note(label + ' · ' + plan.skip)
      if (!plan.process && !plan.sync) continue
      status ??= await api<SoundStatus>('sound-status', {}, signal)
      completed = await enhance(p, s, plan, status, ctx, label)
      if (completed === s) continue
      if (!plan.sync) {
        await commit(completed, key, '后期处理完成')
        continue
      }
      // A failed audit must not rerender a successful GPU job on resume.
      await commit(completed, syncKey, '已同步口型，等待复核')
    }
    signal.throwIfAborted()
    progress(label + ' · 导演复核口型与音轨')
    status ??= await api<SoundStatus>('sound-status', {}, signal)
    const timing =
      completed.autoTiming !== false && status.timing?.ready
        ? await calibrateShot(p, ep, index, completed, signal, { vision: completed.timingVision, progress })
        : undefined
    const checked = timing ? { ...completed, timing } : await reviewSync(p, ep, index, completed, signal)
    if (timing) note(label + ' · ' + timing.detail)
    const audit = timing?.audit ?? checked.lipSync?.audit
    if (audit?.limitation) note(label + ' · ' + audit.limitation)
    if (audit?.issues.length) note(label + ' · ' + audit.issues.join('；'))
    await commit(checked, key, '已复核口型')
  }
  if (!changes) note('没有需要新增或替换的音轨或后期效果。')
  return p
}
