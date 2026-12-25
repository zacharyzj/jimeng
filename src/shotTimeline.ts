import type { Project, Shot } from './types.ts'
import type { Dubbing } from './sound.ts'
import { removeLipSync } from './sound.ts'
import { castVoices, voiceVersion } from './dubbingVoice.ts'
import { characterVoice, voiceKey, monoPcmWav } from './characterVoice.ts'
import { actDialogue, spokenText } from './performance.ts'
import { parseDialogue } from './voiceTurns.ts'
import { api } from './api.ts'
import { readDataURL } from './importFiles.ts'
import { speechWindows } from './directorReview.ts'

export type ActionCue = {
  kind: 'snap' | 'impact' | 'creak' | 'gallop' | 'wake' | 'turn'
  start: number
  end?: number
  source: 'plan' | 'observed'
}
type Window = { start: number; end: number }
export type TimedWord = Window & { text: string }
export type SpeechCue = TimedWord & {
  name: string
  offscreen: boolean
  phrases?: Window[]
  words?: TimedWord[]
}
export type VoiceSource = {
  dialogue: string
  characters: string[]
  voiceDirection: string
  intonation: string
}

function source(s: Shot): VoiceSource {
  return {
    dialogue: s.dialogue.trim(),
    characters: s.characters.map(voiceKey).sort(),
    voiceDirection: s.voiceDirection?.trim() ?? '',
    intonation: s.intonation?.trim() ?? '',
  }
}
export function stampVoice(s: Shot, dub: Dubbing): Dubbing {
  return { ...dub, source: source(s) }
}
function stageNotes(text: string, characters: string[]) {
  return parseDialogue(text, characters, true).map((line) =>
    (line.note ?? '').replace(/【(?:中文|英文)字幕[：:][^】]*】/g, '').trim(),
  )
}
export function scriptChanged(s: Shot) {
  const dub = s.dubbing
  if (!dub) return false
  const before = dub.source
  if (before) {
    if (JSON.stringify(before.characters) !== JSON.stringify(source(s).characters)) return true
    return (
      before.dialogue !== s.dialogue.trim() &&
      JSON.stringify(parseDialogue(before.dialogue, s.characters)) !==
        JSON.stringify(parseDialogue(s.dialogue, s.characters))
    )
  }
  if (dub.dialogue) return dub.dialogue.source.trim() !== s.dialogue.trim()
  // For legacy takes the explicit speaker may only survive as a cast key.
  const lines = parseDialogue(s.dialogue, s.characters)
  if (dub.voice.startsWith('cast:') && lines.some((l) => l.name && 'cast:' + voiceKey(l.name) !== dub.voice))
    return true
  if (!dub.narration && !uploadedVoice(dub) && lines.some((l) => l.offscreen)) return true
  const body = lines.map((l) => l.text).join('\n')
  return ![s.dialogue.trim(), body].includes(dub.text.trim())
}
export function performanceChanged(s: Shot) {
  const dub = s.dubbing
  if (!dub) return false
  const now = source(s)
  return (
    now.voiceDirection !== (dub.source?.voiceDirection ?? '') ||
    now.intonation !== (dub.source?.intonation ?? '') ||
    (!!dub.source &&
      JSON.stringify(stageNotes(dub.source.dialogue, s.characters)) !==
        JSON.stringify(stageNotes(s.dialogue, s.characters)))
  )
}
export const uploadedVoice = (dub: Dubbing) => !!dub.upload || dub.voice === '上传对白'

// Only trust the voice identity actually used for this take. A manually
// selected preset does not depend on a different voice in the asset panel.
export function voiceIssue(p: Project, s: Shot): string {
  const dub = s.dubbing
  if (!dub) return ''
  if (uploadedVoice(dub)) {
    return scriptChanged(s) || performanceChanged(s)
      ? '本镜已改词、改角色或改语气。保留上传的原录音，请重新导入对白或明确生成新配音。'
      : ''
  }
  if (scriptChanged(s)) return '本镜对白或角色已修改，请先重新生成配音，旧配音已保留。'
  if (dub.performance && performanceChanged(s)) return '表演要求已修改，请先重新生成逐句配音，旧配音已保留。'
  if (dub.performance && dub.performance.lines.some((line) => line.end > s.seconds + 0.01))
    return '本镜已有台词超出新时长，请调整时长或重新配音。'
  const cast = castVoices({ ...p, assets: p.assets ?? [] })
  const speaker = parseDialogue(s.dialogue, s.characters)
  for (const line of dub.dialogue?.turns ?? [dub]) {
    const profile = cast.get(line.voice)?.profile
    if (
      (line.voice.startsWith('cast:') && !profile) ||
      (line.voiceVersion ?? line.voice) !== voiceVersion(line.voice, profile)
    )
      return '本镜角色音色已变更或解绑，请先重新生成配音。'
    if (!('end' in line) && !line.manualVoice && !line.voice.startsWith('cast:') && speaker.length === 1) {
      const bound = characterVoice(p, speaker[0].name)
      if (bound && voiceVersion(line.voice, bound) !== (line.voiceVersion ?? line.voice))
        return '角色绑定音色已修改，请先重新生成配音。'
    }
    if ('end' in line && line.end > s.seconds + 0.01) return '本镜已有台词超出新时长，请调整时长或重新配音。'
  }
  return ''
}

// A later observation supersedes a planned cue of the same type. Keep
// distinct repeated impacts, e.g. that of landing followed by each roll.
export function actionTimeline(s: Pick<Shot, 'seconds' | 'cues'>) {
  const valid = (s.cues ?? []).filter(
    (c) =>
      c &&
      Number.isFinite(c.start) &&
      c.start >= 0 &&
      c.start < s.seconds &&
      (c.source === 'observed' || c.source === 'plan') &&
      (c.end === undefined || (Number.isFinite(c.end) && c.end > c.start)),
  )
  const observed = new Set(valid.filter((c) => c.source === 'observed').map((c) => c.kind))
  return valid
    .filter((c) => c.source === 'observed' || !observed.has(c.kind))
    .map((c) => (c.end === undefined ? c : { ...c, end: Math.min(c.end, s.seconds) }))
    .sort((a, b) => a.start - b.start)
}
function linesFor(s: Shot, dub: Dubbing): SpeechCue[] {
  const turns = dub.dialogue?.turns
  if (turns?.length)
    return turns.map(({ start, end, name, text, offscreen }) => ({ start, end, name, text, offscreen }))
  const lines = parseDialogue(s.dialogue, s.characters)
  const single = lines.length === 1 ? lines[0] : undefined
  const body = uploadedVoice(dub) ? lines.map((l) => l.text).join('\n') : dub.text
  return [
    {
      start: 0,
      end: s.seconds,
      name: single?.name ?? '',
      text: body,
      offscreen: dub.narration || lines.some((l) => l.offscreen),
    },
  ]
}
export function shotTimeline(s: Shot) {
  return {
    seconds: s.seconds,
    speech: s.dubbing?.timeline ?? (s.dubbing ? linesFor(s, s.dubbing) : []),
    actions: actionTimeline(s),
    ...(s.dubbing?.performance
      ? { performance: s.dubbing.performance.lines.map(({ recording: _recording, ...line }) => line) }
      : {}),
  }
}
export const wordKey = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase()

// The local aligner uses line-relative seconds. Reject partial transcripts,
// regressing clocks and out-of-bounds results rather than inventing words.
export function timedWords(words: TimedWord[], line: TimedWord) {
  if (!Array.isArray(words) || !words.length || words.length > 4000) return
  let last = 0
  const result: TimedWord[] = []
  for (const w of words) {
    if (
      typeof w?.text !== 'string' ||
      !Number.isFinite(w.start) ||
      !Number.isFinite(w.end) ||
      w.start < last ||
      w.end <= w.start ||
      w.end > line.end - line.start + 0.01
    )
      return
    const end = Math.min(line.end, line.start + w.end)
    if (end <= line.start + w.start) return
    last = w.end
    result.push({ text: w.text, start: line.start + w.start, end })
  }
  if (!wordKey(line.text) || wordKey(result.map((w) => w.text).join('')) !== wordKey(line.text)) return
  return result
}

async function alignLine(decoded: AudioBuffer, line: SpeechCue, signal?: AbortSignal) {
  if (!line.text.trim() || line.text.length > 4000 || line.end - line.start > 120) return
  if (/^(?:[啊呀哇噢哦嗷呜喵汪唉哎]+|a+h+|awoo+|meow+|woof+|yowl+)$/i.test(wordKey(line.text))) return
  const sampleRate = decoded.sampleRate
  const from = Math.round(line.start * sampleRate),
    to = Math.min(decoded.length, Math.round(line.end * sampleRate))
  if (to <= from) return
  const wav = monoPcmWav({
    sampleRate,
    numberOfChannels: decoded.numberOfChannels,
    length: to - from,
    getChannelData: (i) => decoded.getChannelData(i).subarray(from, to),
  })
  const audio = await readDataURL(wav)
  const { words } = await api<{ words: TimedWord[] }>(
    'sound',
    {
      kind: 'align',
      audio,
      text: line.text,
      language: /\p{Script=Han}/u.test(line.text) ? 'Chinese' : 'English',
    },
    signal,
  )
  return timedWords(words, line)
}

export async function measureVoice(
  s: Shot,
  dub: Dubbing,
  signal?: AbortSignal,
  align = false,
): Promise<Dubbing> {
  signal?.throwIfAborted()
  if (typeof OfflineAudioContext === 'undefined') return dub
  const ctx = new OfflineAudioContext(1, 1, 24000)
  const decoded = await ctx.decodeAudioData(await dub.audio.arrayBuffer())
  const step = Math.round(decoded.sampleRate * 0.01)
  const timeline: SpeechCue[] = []
  for (const [i, line] of linesFor(s, dub).entries()) {
    signal?.throwIfAborted()
    const first = Math.round(line.start * decoded.sampleRate)
    const last = Math.min(decoded.length, Math.round(line.end * decoded.sampleRate))
    if (last <= first) throw Error('配音分段超出录音时长，请先检查本镜对白。')
    const power = new Float64Array(Math.ceil((last - first) / step))
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const samples = decoded.getChannelData(ch)
      for (let j = first; j < last; j++)
        power[Math.floor((j - first) / step)] += samples[j] ** 2 / (step * decoded.numberOfChannels)
    }
    const phrases = speechWindows(power, step / decoded.sampleRate, (last - first) / decoded.sampleRate).map(
      (w) => ({ start: w.start + line.start, end: Math.min(line.end, w.end + line.start) }),
    )
    let words = dub.timeline?.[i]?.words
    if (align) {
      try {
        words = await alignLine(decoded, line, signal)
      } catch {
        signal?.throwIfAborted()
      }
    }
    const windows = words ?? phrases
    timeline.push({
      ...line,
      start: windows[0]?.start ?? line.start,
      end: windows.at(-1)?.end ?? line.end,
      phrases,
      words,
    })
  }
  signal?.throwIfAborted()
  return { ...dub, timeline }
}

export async function prepareVoiceForVideo(p: Project, s: Shot, signal?: AbortSignal): Promise<Shot> {
  signal?.throwIfAborted()
  const issue = voiceIssue(p, s)
  if (issue) throw Error(issue)
  let dub = s.dubbing
  if (!dub) return s
  const changed = performanceChanged(s)
  if (changed) {
    // Apply the updated direction to the dry take, never compound a prior edit.
    if (dub.source && dub.source.dialogue !== s.dialogue.trim()) {
      const notes = stageNotes(s.dialogue, s.characters)
      const script = dub.dialogue
      dub = {
        ...dub,
        deliveryNote: notes[0],
        dialogue: script && {
          ...script,
          source: script.source.trim() === dub.source.dialogue ? s.dialogue : script.source,
          turns: script.turns.map((line, i) => ({ ...line, note: notes[i] })),
        },
      }
    }
    dub = await actDialogue(s, dub, 'auto', dub.deliveryNote || spokenText(s.dialogue).note)
    signal?.throwIfAborted()
  }
  if (changed || !dub.timeline) dub = await measureVoice(s, dub, signal)
  if (!changed && dub === s.dubbing) return s
  return { ...s, ...(changed ? removeLipSync(s) : {}), dubbing: stampVoice(s, dub) }
}
