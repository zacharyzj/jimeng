import { monoPcmWav } from './characterVoice.ts'
import { readDataURL } from './importFiles.ts'
import { sampleVideo } from './wanFrames.ts'
import { parseDialogue } from './voiceTurns.ts'
import type { Shot } from './types.ts'

export function usableTake(s?: Partial<Shot>, tailOnly = false) {
  // Speech uncertainty in the middle of a take need not discard a clean, silent
  // end frame. This exception never approves the take or copies its motion.
  const review = s?.quality?.review
  const tailSafe =
    tailOnly &&
    s?.takeState === 'uncertain' &&
    review?.verdict === 'uncertain' &&
    review.issueKind === 'speech' &&
    s.timing?.state === 'aligned' &&
    !!s.quality?.samples &&
    !s.quality.warnings.length &&
    !s.audit?.issues?.length &&
    !!s.dubbing?.timeline?.length &&
    s.dubbing.timeline.every((t) => t.offscreen || t.end <= (s.seconds ?? 0) - 0.3)
  if (
    !s?.video ||
    s.videoSource === 'demo' ||
    s.videoOutdated ||
    (s.takeState && s.takeState !== 'approved' && !tailSafe)
  )
    return false
  if (
    s.quality?.review?.verdict === 'reject' ||
    (s.quality?.review?.verdict === 'uncertain' && !tailSafe) ||
    s.timing?.state === 'rejected'
  )
    return false
  const issues = [
    ...(s.quality?.warnings ?? []),
    ...(s.quality?.review?.issues ?? []),
    ...(s.audit?.issues ?? []),
  ]
  return !issues.some((issue) =>
    /严重|黑屏|全黑|黑帧|过曝|闪烁|穿模|畸变|崩坏|变形|形变|漂移|细节锐减|扭曲|冻结|残影|重影|flicker|deform|black frame/i.test(
      issue,
    ),
  )
}

function referenceTake(prev?: Shot) {
  if (usableTake(prev)) return prev
  if (!prev || !usableTake(prev.lastApproved)) return
  return { ...prev, ...prev.lastApproved }
}

export function previousMotion(shot: Shot, previous?: Shot) {
  const mode = shot.s2v?.continuity ?? 'auto'
  const prev = referenceTake(previous)
  if (mode === 'off' || !prev) return
  if (mode === 'previous') return prev.video
  if (!shot.scene?.trim() || prev.scene?.trim() !== shot.scene.trim()) return
  if (!shot.characters.some((c) => !!c.trim() && prev.characters.includes(c))) return
  if (
    /反打|反拍|反向机位|闪回|梦境|跳切|切至|转场|时间跳跃|多年后|次日|reverse[ -]?(shot|angle)|flashback|jump cut|cut to/i.test(
      shot.description + ' ' + shot.camera,
    )
  )
    return
  return prev.video
}

export function continuityFrames(s: Shot, previous?: Shot): 5 | 13 {
  if (s.s2v?.tailFrames === 5 || s.s2v?.tailFrames === 13) return s.s2v.tailFrames
  const prev = referenceTake(previous)
  const text = s.dialogue.trim()
  if (!prev || (text !== prev.dialogue.trim() && parseDialogue(text, s.characters).length)) return 5
  if (
    /突然|猛地|转身|转头|回头|扭头|惊醒|断裂|跃起|起跳|转向|sudden|turns? (?:around|back)|snaps?/i.test(
      s.description,
    )
  )
    return 5
  const sameAction =
    s.description === prev.description ||
    /延续|继续|保持|沿用|接上|同向|仍然|continues?|keeps? (?:on )?/i.test(s.description)
  return sameAction && (s.camera === prev.camera || /同机位|接上镜|same angle/i.test(s.camera)) ? 13 : 5
}
export function hasVisibleSpeech(s: Shot) {
  if (!s.dubbing || s.dubbing.narration) return false
  const turns = s.dubbing.dialogue?.turns
  if (turns?.length) return turns.some((t) => !t.offscreen)
  const lines = parseDialogue(s.dialogue, s.characters)
  return !lines.length || lines.every((l) => !l.offscreen)
}
export function soundIssue(s: Shot, ratio: string, patches?: boolean) {
  if (s.s2v?.pose && (s.s2v.poseSeconds !== s.seconds || s.s2v.poseRatio !== ratio))
    return '镜头时长或画幅已改变，请重新导入骨骼或移除姿态控制。'
  if (patches === false && (s.s2v?.poseStrength || (s.s2v?.speechStrength && hasVisibleSpeech(s))))
    return '需先安装 S2V 权重增量或恢复原始权重。'
  return ''
}
export async function speechInput(
  audio: Blob,
  seconds: number,
  turns?: { offscreen: boolean; start: number; end: number }[],
) {
  const rate = 16000
  const ctx = new OfflineAudioContext(1, 1, rate)
  const buffer = await ctx.decodeAudioData(await audio.arrayBuffer())
  const size = rate * seconds
  if (buffer.duration > seconds + 0.05) {
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      if (
        buffer
          .getChannelData(ch)
          .subarray(size)
          .some((x) => Math.abs(x) > 0.005)
      )
        throw Error('配音超出镜头时长，请先调整台词或时长。')
    }
  }
  const pcm = new Float32Array(size)
  for (let i = 0; i < buffer.numberOfChannels; i++) {
    const samples = buffer.getChannelData(i)
    for (let j = 0; j < Math.min(size, samples.length); j++) pcm[j] += samples[j] / buffer.numberOfChannels
  }
  // Preserve the original clock. Only condition on the in-frame speakers.
  if (turns?.length && turns.some((t) => t.offscreen)) {
    const audible = new Uint8Array(size)
    for (const t of turns)
      if (!t.offscreen)
        audible.fill(1, Math.max(0, Math.floor(t.start * rate)), Math.max(0, Math.ceil(t.end * rate)))
    for (let i = 0; i < size; i++) if (!audible[i]) pcm[i] = 0
  }
  return monoPcmWav({ length: size, sampleRate: rate, numberOfChannels: 1, getChannelData: () => pcm })
}
export async function screenSpeech(s: Shot) {
  if (!s.dubbing || !hasVisibleSpeech(s)) return undefined
  const wav = await speechInput(s.dubbing.audio, s.seconds, s.dubbing.dialogue?.turns)
  return (await readDataURL(wav)).split(',')[1]
}
export async function wanInputs(s: Shot, prev: Shot | undefined, ratio: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const issue = soundIssue(s, ratio)
  if (issue) throw Error(issue)
  const previous = previousMotion(s, prev)
  if (!previous && s.s2v?.continuity === 'previous')
    throw Error('指定的上一镜缺少可用原片，请先生成前镜或关闭接续。')
  const data = async (blob: Blob) => (await readDataURL(blob)).split(',')[1]
  const speech = await screenSpeech(s)
  const pose = s.s2v?.pose ? await data(s.s2v.pose) : undefined
  signal.throwIfAborted()
  const motion = previous
    ? await data(await sampleVideo(previous, ratio, s.seconds, true, signal, continuityFrames(s, prev)))
    : undefined
  signal.throwIfAborted()
  return {
    speech,
    pose,
    motion,
    speechStrength: speech ? (s.s2v?.speechStrength ?? 0) : 0,
    poseStrength: pose ? (s.s2v?.poseStrength ?? 0) : 0,
  }
}
