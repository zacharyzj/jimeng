import { shotVideoAgent } from './media.ts'
import { clipDuration } from './subtitles.ts'
import type { Project, Shot } from './types.ts'
import type { Dubbing } from './sound.ts'
import type { TimedLine } from './voiceTurns.ts'
import { wav } from './voiceTurns.ts'

const rate = 24000
export type Reading = Omit<TimedLine, 'start' | 'end'> & {
  group: number
  samples: Int16Array
  instruct?: string
  recording?: NonNullable<Dubbing['performance']>['lines'][number]['recording']
}

// Never resize existing footage, imported motion or work that may resume at a provider.
export function paceLock(s: Shot) {
  if (s.pendingRun || s.videoReceipt) return '已有视频任务'
  if (s.video || s.synced || s.processed || s.lastApproved || s.alternative || s.quality) return '已有画面'
  if (s.s2v?.pose) return '已绑定骨骼'
  if (s.dubbing?.upload || s.dubbing?.voice === '上传对白') return '已有上传录音'
  return ''
}

export function shotBounds(project: Project, s: Shot, follow: boolean) {
  if (!follow || paceLock(s)) {
    const duration = Math.min(clipDuration(s), s.seconds)
    return { min: duration, max: duration, locked: true }
  }
  switch (shotVideoAgent(project, s).provider) {
    case 'comfyui':
      return { min: 3, max: 5 }
    case 'customVideo':
      return { min: 4, max: 15 }
    default:
      return { min: 3, max: 15 }
  }
}

// All offsets come from the recorded PCM. Only shorten inter-sentence silence,
// never speech, breaths or within-sentence pauses, to meet a provider limit.
export function sequenceReadings(
  readings: Reading[],
  original: string[],
  before: number,
  bounds: { min: number; max: number; locked?: boolean },
) {
  const { min, max } = bounds
  if (!readings.length || !(min > 0 && max >= min && max <= 30)) throw Error('镜头时长或台词无效。')
  // Each consecutive pair in a take already has a pause around its cut.
  const addGap = readings.map(({ recording }, i) => {
    const next = readings[i + 1]
    return (
      !!next &&
      !(recording && next.recording?.id === recording.id && next.recording.index === recording.index + 1)
    )
  })
  const gaps = addGap.filter(Boolean).length
  const total = readings.reduce((a, r) => a + r.samples.length, 0)
  const capacity = Math.round(max * rate)
  if (total + gaps * Math.round(rate * 0.05) > capacity)
    throw Error(
      '自然配音需要 ' +
        (total / rate + gaps * 0.05).toFixed(2) +
        ' 秒，' +
        (bounds.locked ? '已有时长' : '当前模型单镜上限') +
        '为 ' +
        max +
        ' 秒。请拆分对白或换用更长镜头。未截断或加速录音。',
    )
  const gap = !gaps ? 0 : Math.min(Math.round(0.16 * rate), Math.floor((capacity - total) / gaps))
  const used = total + gap * gaps
  const seconds = Math.min(max, Math.max(min, Math.ceil(used / rate + 0.22)))
  const pcm = new Int16Array(Math.round(seconds * rate))
  let at = Math.min(Math.round(rate * 0.18), Math.floor((pcm.length - used) * 0.4))
  const turns: TimedLine[] = []
  const lines: NonNullable<Dubbing['performance']>['lines'] = []
  for (const { group, samples, instruct, recording, ...r } of readings) {
    const start = at / rate
    pcm.set(samples, at)
    at += samples.length
    const end = at / rate
    if (addGap[lines.length]) at += gap
    lines.push({
      name: r.name,
      text: r.text,
      offscreen: r.offscreen,
      start,
      end,
      instruct,
      ...(recording && { recording }),
    })
    // Preserve the original speaker turn for attribution, translations and retakes.
    if (turns[group]) turns[group].end = end
    else turns.push({ ...r, text: original[group], start, end })
  }
  return { seconds, audio: wav(pcm), turns, performance: { before, recorded: used / rate, lines } }
}

export function withPacing(s: Shot, seconds: number): Shot {
  if (s.seconds === seconds) return s
  if (paceLock(s)) throw Error('已有画面或录音，保留原时长。')
  const scale = seconds / s.seconds
  return {
    ...s,
    seconds,
    direction: undefined,
    draftDirection: undefined,
    cues: s.cues?.map((c) =>
      c.source === 'plan'
        ? { ...c, start: c.start * scale, ...(c.end === undefined ? {} : { end: c.end * scale }) }
        : c,
    ),
  }
}
