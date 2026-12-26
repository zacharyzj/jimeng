import { episodeTargetSeconds } from './project.ts'
import { mediaAgent, shotTier, shotVideoAgent } from './media.ts'
import { videoModelFor, videoStats } from './videoPlan.ts'
import { isPreview } from './videoSource.ts'
import { scenePlan } from './sceneContinuity.ts'
import { inImageScope } from './imagePlan.ts'
import type { WorkflowAction, WorkflowLedger, WorkflowRequest } from './automationTypes.ts'
import type { Project, Shot, ComfyStatus } from './types.ts'

export const actionLabels: Record<WorkflowAction, string> = {
  generate_script: '剧本',
  generate_assets: '角色与场景',
  generate_storyboard: '分镜',
  generate_voice: '表演与配音',
  generate_frames: '首帧与关键帧',
  generate_video: '视频与审片',
  review_shot: '复核',
  repair_shot: '单镜返工',
  generate_audio: '环境音与音效',
  postprocess: '后处理',
  export_episode: '导出',
  auto_direct: '自动导演',
}

// The editor replaces changed project fields, including the script history on rename.
// Only advance checkpoints that were current *before* this isolated title change.
export function ledgerAfterRename(previous: Project, next: Project, ledger: WorkflowLedger): WorkflowLedger {
  if (previous.title === next.title || next.updated <= previous.updated) return ledger
  if (previous.versions !== next.versions) {
    const added = next.versions.length - previous.versions.length
    if (
      added < 1 ||
      next.versions[0].title !== next.title ||
      next.versions.slice(0, added).some((item) => item.label !== '重命名') ||
      previous.versions.some((item, i) => item !== next.versions[added + i])
    )
      return ledger
  }
  const fields = new Set([...Object.keys(previous), ...Object.keys(next)] as (keyof Project)[])
  for (const field of fields) {
    if (field === 'title' || field === 'updated' || field === 'versions') continue
    if (previous[field] !== next[field]) return ledger
  }
  return {
    ...ledger,
    jobs: ledger.jobs.map((job) =>
      job.state !== 'completed' && job.base === previous.updated ? { ...job, base: next.updated } : job,
    ),
  }
}

type Range = { episode: number; shot?: number }
export function selected(p: Project, range: Range) {
  const ep = p.episodes[range.episode - 1]
  if (!ep) throw Error('该集不存在，请先查看工程。')
  if (range.shot !== undefined && !ep.shots[range.shot - 1]) throw Error('镜头不存在，请先查看分镜。')
  return range.shot ? [ep.shots[range.shot - 1]] : ep.shots
}

export function autoActions(p: Project, r: Range & Pick<WorkflowRequest, 'effects'>): WorkflowAction[] {
  const shots = selected(p, r)
  const actions: WorkflowAction[] = []
  if (!r.shot) {
    if (!p.episodes[r.episode - 1].body.trim() && !shots.length) actions.push('generate_script')
    if (!p.cutId) actions.push('generate_assets')
    if (!shots.length) actions.push('generate_storyboard')
  }
  const real = shots.length
    ? shots.some((s) => shotVideoAgent(p, s).provider !== 'demo')
    : mediaAgent(p, 'video').provider !== 'demo'
  const skipVoice = !!p.audioPlan && (!shots.length || shots.every((s) => !s.dialogue.trim()))
  if (real && !skipVoice) actions.push('generate_voice')
  if (!p.cutId && mediaAgent(p, 'image').provider !== 'demo') actions.push('generate_frames')
  actions.push('generate_video', 'generate_audio')
  if (r.effects?.length) actions.push('postprocess')
  if (!r.shot) actions.push('export_episode')
  return actions
}

export function summary(p: Project) {
  const targetSeconds = episodeTargetSeconds(p.episodeMinutes)
  const audio = p.audioPlan
  return {
    projectId: p.id,
    title: p.title,
    episodes: p.episodes.length,
    ...(targetSeconds ? { episodeMinutes: p.episodeMinutes, targetSeconds } : {}),
    ...(audio
      ? {
          audioPlan: {
            fileName: audio.fileName,
            duration: audio.duration,
            bpm: audio.bpm,
            sections: audio.sections.length,
            hits: audio.hits.length,
            hasLyrics: !!(audio.timedLyrics?.length || audio.lyrics),
          },
        }
      : {}),
    style: p.style.name,
    ratio: p.ratio,
    updated: p.updated,
    shots: p.episodes.reduce((n, e) => n + e.shots.length, 0),
  }
}
export function stageView(p: Project, s: Shot, position: number, state?: ComfyStatus) {
  const agent = shotVideoAgent(p, s)
  const run = s.renderRun
  const location = scenePlan(p, s)
  return {
    shot: position,
    seconds: s.seconds,
    scene: s.scene,
    ...(location ? { scenePlan: location } : {}),
    characters: s.characters,
    tier: shotTier(s),
    tierReason: s.tierReason,
    planned: { ...agent, model: videoModelFor(p, s, state) },
    firstFrame: !!s.firstFrame,
    keyFrame: !!s.keyFrame,
    framesOutdated: !!s.framesOutdated,
    voice: !!s.dubbing,
    voiceDirection: s.voiceDirection,
    ...(s.transition ? { transition: s.transition } : {}),
    ...(s.beatCue ? { beatCue: s.beatCue } : {}),
    ambience: !!s.ambience,
    processed: !!s.processed,
    synced: !!s.synced,
    video: !s.video ? 'missing' : isPreview(s) ? 'preview' : s.videoSource || 'imported',
    videoOutdated: !!s.videoOutdated,
    pending: !!s.pendingRun,
    state: s.takeState,
    review: s.quality?.review?.verdict,
    warnings: s.quality?.warnings,
    issues: s.quality?.review?.issues,
    versions: s.takeHistory?.length || 0,
    render: run
      ? {
          id: run.id,
          model: run.model,
          seed: run.seed,
          resolution: run.resolution,
          attempt: run.attempt,
          created: run.created,
          lightx2v: run.lightx2v,
          seconds: run.seconds,
          workflowHash: run.recipe?.workflowHash,
        }
      : undefined,
  }
}
export function projectView(p: Project, episode?: number, shot?: number, state?: ComfyStatus) {
  const base = {
    ...summary(p),
    agents: p.agents,
    image: mediaAgent(p, 'image'),
    video: mediaAgent(p, 'video'),
    premiumVideo: p.mediaAgents?.premiumVideo,
  }
  if (!episode)
    return {
      ...base,
      chapters: p.episodes.map((e, i) => ({
        episode: i + 1,
        title: e.title,
        script: !!e.body,
        shots: e.shots.length,
        seconds: e.shots.reduce((n, s) => n + s.seconds, 0),
        ...videoStats(e.shots),
      })),
    }
  const shots = selected(p, { episode, shot })
  const e = p.episodes[episode - 1]
  return {
    ...base,
    episode,
    episodeTitle: e.title,
    episodeSeconds: e.shots.reduce((n, s) => n + s.seconds, 0),
    outline: e.outline,
    body: shot ? undefined : e.body.slice(0, 12000),
    bodyTruncated: !shot && e.body.length > 12000,
    assets: p.assets
      .filter((a) => inImageScope(a, { kind: 'episode', episode }))
      .map((a) => ({ name: a.name, kind: a.kind, variant: a.variant, image: !!a.image })),
    items: shots.map((s, i) => ({
      ...stageView(p, s, shot || i + 1, state),
      ...(shot
        ? {
            camera: s.camera,
            description: s.description,
            dialogue: s.dialogue,
            expectation: s.expectation,
            videoPrompt: s.videoPrompt,
            reviewDetail: s.quality?.review,
            audit: s.audit,
            history: s.takeHistory
              ?.slice(-8)
              .map(({ id, created, state, reason, seed }) => ({ id, created, state, reason, seed })),
          }
        : {}),
    })),
  }
}

export function assertReadyForExport(shots: Shot[]) {
  if (!shots.length) throw Error('没有可导出的镜头。')
  for (const [i, s] of shots.entries()) {
    const reason = !s.video
      ? '缺少视频'
      : s.pendingRun
        ? '仍有待找回的任务'
        : s.videoOutdated
          ? '视频已过期'
          : s.timing?.state === 'rejected'
            ? '口型复核未通过'
            : s.takeState === 'rejected' || s.quality?.review?.verdict === 'reject'
              ? '导演复核未通过'
              : ''
    if (reason) throw Error('镜头 ' + (i + 1) + ' ' + reason + '，已保留进度，请先检查该镜头。')
  }
}
