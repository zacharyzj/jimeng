import { api, message } from './api.ts'
import type { Episode, Project, Shot } from './types.ts'
import { timingInput, type Mouth, type TimingReport } from './sound.ts'
import { readDataURL } from './importFiles.ts'
import { inspectVideo } from './videoQuality.ts'
import { canReview } from './videoReview.ts'
import { clipDuration } from './subtitles.ts'
import { auditSync, trackLevel } from './directorReview.ts'
import { deliveryFor } from './performance.ts'
import { parseDialogue } from './voiceTurns.ts'

type Anchor = Mouth & { time: number }
type Range = { start: number; end: number; mouth?: Mouth; stylized: boolean; anchors: Anchor[] }

const nonverbal = (text?: string) =>
  /^(?:嗷呜+|汪+|喵+|awoo+|woof|meow)[!！.。…~ ]*$/i.test(text?.trim() ?? '')

function syncedSegment(s: Shot, name: string, start: number, end: number) {
  return s.lipSync?.segments?.find(
    (part) => part.name === name && Math.abs(part.start - start) < 0.002 && Math.abs(part.end - end) < 0.002,
  )
}

function activeTurns(s: Shot, seconds: number, includeSilence = false) {
  const dub = s.dubbing
  if (!dub || dub.narration) return []
  const lines = parseDialogue(s.dialogue, s.characters)
  const names = [...new Set(lines.filter((l) => !l.offscreen && l.name).map((l) => l.name))]
  const measured = s.lipSync?.start === undefined && s.lipSync?.end === undefined ? dub.timeline : undefined
  const turns = measured ??
    dub.dialogue?.turns ?? [
      {
        name: names.length === 1 ? names[0] : '',
        text: dub.text,
        // Without speaker timings a mixed recording cannot safely be assigned
        // to a single visible character.
        offscreen: lines.some((l) => l.offscreen),
        start: s.lipSync?.start ?? 0,
        end: s.lipSync?.end ?? seconds,
      },
    ]
  const sustained =
    (s.renderRun?.h3Audio || (s.videoS2V?.speech && s.videoWanCue?.includes('single sustained cry'))) &&
    s.characters.length === 1 &&
    turns.length === 1
  return turns.flatMap(({ start, end, offscreen, name, text }, j) => {
    if (offscreen || (!sustained && nonverbal(text)) || start >= seconds || start >= end) return []
    // The measured window is trimmed to voiced samples. For inspection keep
    // the speaker's full slot, including rests, never another speaker's slot.
    if (includeSilence && measured) {
      const slot = dub.dialogue?.turns[j]
      const matchesSync = !s.lipSync?.segments || (slot && syncedSegment(s, name, slot.start, slot.end))
      if (slot && slot.name === name && !slot.offscreen && matchesSync) {
        start = slot.start
        end = slot.end
      } else if (!s.lipSync?.segments && !dub.dialogue?.turns.length && turns.length === 1) {
        start = 0
        end = seconds
      }
    }
    return [{ start, end: Math.min(end, seconds), name, turn: j + 1 }]
  })
}

// Supply measured phrase times as motion cues. The S2V branch also
// receives the waveform, while I2V and TI2V only see the text.
export function wanSpeechBeats(s: Shot, phrases: { start: number; end: number }[]) {
  const turns = activeTurns(s, s.seconds)
  if (!turns.length || !phrases.length) return ''
  const multiple = s.characters.length > 1 || new Set(turns.map((t) => t.name)).size > 1
  if (!s.dubbing?.dialogue?.turns?.length) {
    const lines = parseDialogue(s.dialogue, s.characters)
    if (lines.some((l) => l.offscreen || nonverbal(l.text))) return ''
  }
  if (multiple && turns.some((t) => !t.name || !s.characters.includes(t.name))) return ''
  const windows = turns.flatMap((turn) =>
    phrases.flatMap((p) => {
      const from = Math.max(0, p.start, turn.start)
      const to = Math.min(p.end, turn.end)
      if (!(to - from >= 0.06)) return []
      return [(multiple ? turn.name.slice(0, 32) + ' ' : '') + from.toFixed(2) + '-' + to.toFixed(2)]
    }),
  )
  // Do not silently truncate a later line and ask for closed lips over it.
  if (!windows.length || windows.length > 8) return ''
  const dub = s.dubbing!
  const delivery = deliveryFor(s, dub.text, false, dub.delivery, dub.deliveryNote)
  const motion = multiple
    ? 'Only the named speaker moves their lips in each beat.'
    : delivery === 'tender'
      ? 'Small, gentle lip movements during each beat.'
      : delivery === 'urgent' || delivery === 'startled'
        ? 'Quick, distinct jaw movements during each beat.'
        : 'Natural lip movements in time with the speech.'
  return (
    'Visible speech beats (seconds): ' +
    windows.join(', ') +
    '. ' +
    motion +
    ' ' +
    (windows.length > 1
      ? 'Lips meet in the pause, stay closed after the final beat. '
      : 'Lips close after the line. ') +
    'Keep the mouth clearly visible above any props.'
  )
}

// A named short call should produce one visible jaw action, not a string
// of syllables. Only do this for a lone, audible, in-frame character.
export function s2vSpeechBeats(s: Shot, phrases: { start: number; end: number }[]) {
  const dub = s.dubbing
  if (!dub || dub.narration || !phrases.length) return ''
  const lines = parseDialogue(s.dialogue, s.characters)
  const call = lines.length === 1 ? lines[0].text : dub.text
  if (
    s.characters.length === 1 &&
    !lines.some((l) => l.offscreen) &&
    lines.length <= 1 &&
    !dub.dialogue?.turns?.some((t) => t.offscreen) &&
    phrases.length === 1 &&
    (nonverbal(call) ||
      /惊叫|惨叫|尖叫|喊叫|呼救|yowl|scream|meow[- ]?a+/i.test((s.voiceDirection ?? '') + ' ' + call))
  ) {
    const { start, end } = phrases[0]
    const motion =
      end - start >= 0.65
        ? 'Open the mouth wide for a single sustained cry. Lower jaw drops with the voice, the mouth stays open through the vowel, then closes at the end of the cry. Keep the muzzle visible.'
        : 'Open the mouth briefly for a single call. Close the mouth when the sound stops.'
    return motion + ' Voice active at ' + start.toFixed(2) + '–' + end.toFixed(2) + ' seconds.'
  }
  return wanSpeechBeats(s, phrases)
}

export async function wanSpeechCue(s: Shot, sound = false) {
  if (!s.dubbing || s.dubbing.narration) return ''
  const measured = s.dubbing.timeline?.flatMap((line) => {
    if (line.offscreen) return []
    if (!line.words?.length) return line.phrases ?? []
    const beats: { start: number; end: number }[] = []
    for (const word of line.words) {
      const prior = beats.at(-1)
      if (prior && word.start - prior.end < 0.12) prior.end = word.end
      else beats.push({ start: word.start, end: word.end })
    }
    return beats
  })
  const windows = measured ?? (await trackLevel(s.dubbing.audio, 1, s.seconds, 0, false, true))?.phrases ?? []
  return (sound ? s2vSpeechBeats : wanSpeechBeats)(s, windows)
}

// Vision points are observations of *specific* samples, never tracking or edit
// commands. Samples in another voice's time range cannot start a new track.
export function timingRanges(s: Shot, seconds: number, samples: number, points: unknown, manual?: Mouth) {
  const turns = activeTurns(s, seconds, true)
  const multiple = s.characters.length > 1 || new Set(turns.map((t) => t.name)).size > 1
  const inset = Math.min(0.05, seconds / (samples * 2))
  const seen = new Set<number>()
  const valid = Array.isArray(points) && points.length <= samples ? points : []
  const ranges: Range[] = []
  for (const { name, start, end, turn } of turns) {
    const matched = syncedSegment(s, name, start, end)
    const mouth = matched?.mouth ?? (turns.length === 1 ? (manual ?? s.mouth) : undefined)
    const anchors: Anchor[] = []
    let styled = 0
    for (const p of valid) {
      if (
        !p ||
        p.turn !== turn ||
        !Number.isInteger(p.frame) ||
        p.frame < 1 ||
        p.frame > samples ||
        seen.has(p.frame)
      )
        continue
      const { x, y, width } = p
      if (
        ![x, y, width].every(Number.isFinite) ||
        y <= 0 ||
        y >= 1 ||
        width < 0.01 ||
        width > 0.45 ||
        x - width / 2 < 0 ||
        x + width / 2 > 1
      )
        continue
      const time = inset + ((seconds - 2 * inset) * (p.frame - 1)) / (samples - 1)
      if (!Number.isFinite(time) || time < start || time >= end) continue
      if (valid.filter((other) => other?.frame === p.frame).length !== 1) continue
      seen.add(p.frame)
      anchors.push({ x, y, width, time })
      if (p.stylized === true) styled++
    }
    // Explicit targeting has priority over an inferred identity. Do not assign a
    // silent listener by default when a second character might be speaking.
    if (Array.isArray(points) && !mouth && anchors.length < 2) continue
    if (multiple && !mouth && (!name || anchors.length < 2)) continue
    if (s.lipSync?.segments && !matched) continue
    ranges.push({
      start,
      end,
      mouth,
      stylized: styled >= 2 && styled >= anchors.length * 0.75,
      anchors: mouth ? [] : anchors.sort((a, b) => a.time - b.time),
    })
  }
  return ranges
}

export function timingPending(s: Shot): TimingReport | undefined {
  if (!timingInput(s) || s.videoSource === 'demo') return
  if (!s.dubbing) {
    const spoken = parseDialogue(s.dialogue, s.characters).some((l) => !l.offscreen && !nonverbal(l.text))
    return spoken
      ? { state: 'waiting', detail: '已有画面，生成对白后自动检查口型。' }
      : { state: 'skipped', detail: '没有画内对白，无需校准。' }
  }
  if (s.dubbing.narration || !activeTurns(s, clipDuration(s)).length)
    return { state: 'skipped', detail: '无可用画内对白，跳过旁白、画外音和动物叫声。' }
}

export async function calibrateShot(
  p: Project,
  episode: Episode,
  index: number,
  s: Shot,
  signal: AbortSignal,
  options: {
    vision?: boolean
    manual?: Mouth
    sheet?: string
    samples?: number
    progress?: (stage: string) => void
  } = {},
): Promise<TimingReport | undefined> {
  signal.throwIfAborted()
  const input = timingInput(s)
  if (!input || s.videoSource === 'demo') return
  const pending = timingPending(s)
  if (pending || !s.dubbing) return pending
  if (s.videoOutdated) return { state: 'uncertain', detail: '分镜已修改，请先更新画面。' }
  const vision = options.vision !== false && canReview(p)
  const current = (shot: Shot) => ({
    ...episode,
    shots: episode.shots.map((old, j) => (j === index ? shot : old)),
  })
  let audit: TimingReport['audit']
  try {
    options.progress?.('导演检查说话人与对白时码…')
    let { sheet, samples = 0 } = options
    if (vision && !sheet) {
      const inspected = await inspectVideo(input, s, signal)
      sheet = inspected.sheet
      samples = inspected.report.samples
    }
    let points: unknown
    const base = { ...s, timing: undefined }
    audit = await auditSync(p, current(base), index, vision ? sheet : undefined, signal, {
      samples,
      receive: (value) => (points = value),
    })
    const seconds = clipDuration(s)
    const ranges = timingRanges(s, seconds, samples, points, options.manual)
    if (/卡通|动画|动漫|漫画|cartoon|anime/i.test(p.style.name)) {
      for (const range of ranges) if (range.mouth) range.stylized = true
    }
    if (!ranges.length) return { state: 'uncertain', detail: '没有可靠匹配的画内说话人，保留原画。', audit }
    options.progress?.('本机逐帧比对嘴部和独立人声…')
    const video = await readDataURL(input.slice(0, input.size, input.type.split(';')[0]))
    const audio = await readDataURL(s.dubbing.audio)
    signal.throwIfAborted()
    const report = await api<TimingReport<string>>('sound', { kind: 'timing', ranges, video, audio }, signal)
    signal.throwIfAborted()
    if (
      !report ||
      typeof report.detail !== 'string' ||
      !['aligned', 'corrected', 'uncertain', 'rejected'].includes(report.state)
    )
      throw Error('请更新本机口型组件。')
    const { video: url, ...metrics } = report
    const missing = activeTurns(s, seconds).length - (metrics.segments?.length ?? 0)
    if (missing > 0 && metrics.segments?.length) {
      metrics.detail += ' 另有 ' + missing + ' 段缺少证据，未改动。'
      if (metrics.state === 'aligned') metrics.state = 'uncertain'
    }
    if (metrics.state !== 'corrected') return { ...metrics, audit }
    if (!url?.startsWith('data:video/mp4;base64,') || !metrics.segments?.some((r) => r.after))
      throw Error('校准候选片或复测数据不完整。')
    const clip = await (await fetch(url, { signal })).blob()
    options.progress?.('复核候选片的时长、嘴周和前景…')
    const checked = await inspectVideo(clip, s, signal)
    if (!checked.sheet || !checked.report.duration || Math.abs(seconds - checked.report.duration) > 0.055)
      throw Error('候选片解码或时长不符。')
    if (vision) {
      const final = await auditSync(p, current({ ...base, timing: metrics }), index, checked.sheet, signal)
      signal.throwIfAborted()
      if (final.rejectTiming || final.limitation)
        return { ...metrics, state: 'rejected', detail: '导演未通过候选片复核，保留原画。', audit: final }
      audit = final
    }
    return { ...metrics, video: clip, audit }
  } catch (e) {
    signal.throwIfAborted()
    return { state: 'uncertain', detail: '校准未完成，已保留原画。' + message(e), audit }
  }
}
