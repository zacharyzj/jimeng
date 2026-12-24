import type { Shot } from './types.ts'

// A turn can contain several calls. Do not animate the silence between them,
// and never guess the timing of a line from its character count.
export function voiceBeats(s: Shot) {
  if (!s.dubbing || s.dubbing.narration) return []
  const beats: { speaker: string; start: number; end: number }[] = []
  for (const line of s.dubbing.timeline ?? []) {
    if (line.offscreen) continue
    const speaker = line.name.trim() || (s.characters.length === 1 ? s.characters[0].trim() : '')
    if (s.characters.length > 1 && (!speaker || !s.characters.includes(speaker))) return []
    const windows = line.words?.length ? line.words : (line.phrases ?? [])
    for (const w of windows) {
      const start = Math.max(0, line.start, w.start),
        end = Math.min(s.seconds, line.end, w.end)
      if (!Number.isFinite(start + end) || end <= start) continue
      beats.push({ speaker, start, end })
    }
  }
  const merged: typeof beats = []
  for (const beat of beats.sort((a, b) => a.start - b.start)) {
    const prev = merged.at(-1)
    if (prev && prev.speaker === beat.speaker && beat.start - prev.end < 0.12)
      prev.end = Math.max(prev.end, beat.end)
    else merged.push(beat)
  }
  return merged
}
const sec = (t: number) => t.toFixed(2) + 's'
export function voiceStages(s: Shot) {
  const beats = voiceBeats(s)
  if (!beats.length) return
  const actors = new Set(beats.map((t) => t.speaker))
  const multi = actors.size > 1 || s.characters.length > 1
  const start = beats[0].start,
    end = Math.max(...beats.map((b) => b.end))
  const cry =
    beats.length === 1 &&
    /惊叫|尖叫|惨叫|嚎叫|嗷呜|^啊+[!！…]*\s*$|scream|yelp|single cry/i.test(
      (s.dubbing?.text ?? '').trim() + ' ' + (s.voiceDirection ?? ''),
    )
  return { beats, start, end, cry, multi, seconds: s.seconds }
}
export const followMotion =
  'Continue the incoming movement without resetting the pose, eyeline, lighting, screen direction or prop positions.'
export function performanceCue(s: Shot, repair?: string) {
  const plan = voiceStages(s)
  if (!plan) return ''
  const { beats, start, end, cry, multi, seconds } = plan
  const intervals = beats
    .map((b) => (multi ? b.speaker.slice(0, 40) + ' ' : '') + sec(b.start) + '–' + sec(b.end))
    .join(', ')
  const finish = seconds - end >= 0.08
  return [
    repair &&
      'Retake. Keep the mouth clearly visible throughout. Match each opening and closure exactly to the following performance.',
    start >= 0.08 && 'Before ' + sec(start) + ', lips together, anticipate with the eyes and posture only.',
    (cry ? 'One brief vocalization' : 'Visible speech') + ' at ' + intervals + '.',
    multi
      ? 'Only each named speaker articulates in their interval. Listeners react silently.'
      : cry
        ? 'Drop the jaw once with the voice, sustain the vowel.'
        : 'Articulate in rhythm with the voice, matching its intensity.',
    beats.length > 1 && 'Bring lips together in each silent pause, reopen for the next beat.',
    finish &&
      'At ' +
        sec(end) +
        ' the lips meet decisively and stay closed through ' +
        sec(seconds) +
        '. Continue the final physical action silently, face unobstructed.',
    repair === 'silent' || repair === 'missed'
      ? 'Show a distinct jaw opening on every voiced beat, including the last one.'
      : repair === 'wrong'
        ? 'Keep the listener’s lips still. Show the named speaker’s face.'
        : repair === 'early'
          ? 'Hold the jaw still up to the exact onset.'
          : repair === 'pause'
            ? 'Make the silent break a clearly closed-mouth beat.'
            : repair && finish
              ? 'The final silent pose with sealed lips is the main action after the sound ends.'
              : '',
  ]
    .filter(Boolean)
    .join(' ')
}

export function performedMotion(s: Shot, motion: string, continuing = false, repair?: string) {
  const cue = performanceCue(s, repair)
  return {
    cue,
    prompt: [continuing && followMotion, repair && cue, motion, !repair && cue].filter(Boolean).join(' '),
  }
}
