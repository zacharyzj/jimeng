import { api } from './api.ts'
import { voiceKey } from './characterVoice.ts'
import { castVoices, speechRequest, voiceVersion } from './dubbingVoice.ts'
import { readDataURL } from './importFiles.ts'
import type { Project } from './types.ts'

export type DialogueLine = { name: string; text: string; offscreen: boolean; note?: string }
export type VoicedLine = DialogueLine & { voice: string; instructed?: boolean }
export type TimedLine = VoicedLine & { start: number; end: number; voiceVersion: string }

const note = /【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\)/g
const direction =
  /^(?:画面(?:与动作)?|动作(?:说明)?|转场|音效|声音|环境音效?|背景音(?:乐)?|运镜|镜头|音乐|音响|BGM|SFX|action|music|sound(?: effects?)?|camera|ambience)$/i
const silence =
  /^(?:[-—…]+|无(?:台词|对白|对话|旁白|人声|声音|声)?|没有(?:对白|台词|对话)|静默|沉默|仅(?:环境音|音效|音乐|背景音)|无声镜头|none|null|n\/a|no (?:dialogue|speech|lines)|silence)[。.!！\s]*$/i
const narration =
  /旁白|画外[音声]?|内心(?:独白|音|声|活动)|心理活动|心声|独白|\b(?:narrator|narration|voice[- ]?over|off[- ]?screen|V\.?O|O\.?S)\b\.?/i

// Prefer names on this shot. After a sentence boundary also accept guest speakers
// without assets. Keep times like 10:30 and unlabelled dialogue intact.
export function parseDialogue(text: string, names: string[], withNotes = false): DialogueLine[] {
  const cast = new Map(names.filter((name) => name.trim()).map((name) => [voiceKey(name), name.trim()]))
  const single = cast.size === 1 ? [...cast.values()][0] : ''
  const lines: DialogueLine[] = []
  for (const raw of text.split(/\r\n?|\n/)) {
    const row = raw.trim().split(/[△▲※]/, 1)[0]
    if (!row) continue
    let label = ''
    let from = 0
    const add = (end: number) => {
      const phrase = row.slice(from, end).trim()
      const words = phrase
        .replace(note, '')
        .replace(/[;；|/]+\s*$/, '')
        .trim()
        .replace(/^[“"「『](.*)[”"」』]$/, '$1')
        .trim()
      if (!words || silence.test(words)) return
      const bare = label.replace(note, '').trim() || label.replace(/[【】\[\]（）()]/g, '').trim()
      if (direction.test(bare) || /^[【\[](?:动作|音效|音乐|环境音|SFX|BGM)[】\]]/i.test(phrase)) return
      const leading = phrase.match(/^(?:【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\))+/)?.[0] ?? ''
      const offscreen = narration.test(label) || narration.test(leading)
      const speaker = bare.replace(narration, '').trim() || bare
      const name = cast.get(voiceKey(speaker)) ?? (speaker || (offscreen ? '' : single))
      const directionNote = withNotes ? (label + ' ' + phrase).match(note)?.join(' ') : undefined
      lines.push({ name, text: words, offscreen, ...(directionNote ? { note: directionNote } : {}) })
    }
    // Punctuation in stage directions and translations is not a speaker
    // boundary. Keep UTF-16 offsets so the original notes still identify VO.
    const boundaries = row.replace(note, (s) => '_'.repeat(s.length))
    for (const { index } of boundaries.matchAll(/[：:](?!\/\/)/g)) {
      if (/\d/.test(row[index - 1]) && /\d/.test(row[index + 1])) continue
      const before = row.slice(from, index).trimEnd()
      // A space can introduce a known name inside a line even without punctuation.
      // Do not eat the words before the name, especially in English dialogue.
      const suffix = boundaries
        .slice(from, from + before.length)
        .match(/(?:^|(?<=[\s。!?！？…；;|/”"」』，,]))([\p{L}【\[(（][^:：。!?！？…；;|/”"」』，,]{0,55})$/u)
      if (!suffix) continue
      const original = before.slice(-suffix[1].length)
      let header = original
      for (const part of suffix[1].matchAll(/\s+(?=\S)/g)) {
        const tail = original.slice(part.index + part[0].length)
        const name = tail.replace(note, '').trim()
        if (!cast.has(voiceKey(name)) && !direction.test(name) && !narration.test(name)) continue
        header = tail
        break
      }
      const clean = header.replace(note, '').trim() || header.replace(/[【】\[\]（）()]/g, '').trim()
      if (!/^\p{L}[\p{L}\d·. '’-]{0,39}$/u.test(clean)) continue
      const boundary = from + before.length - header.length
      if (from && !row.slice(from, boundary).trim()) continue
      add(boundary)
      label = header
      from = index + 1
    }
    add(row.length)
  }
  return lines
}

// Keep the director's attribution in the editable script. The original shot text
// is stamped separately for stale checks and must never be overwritten here.
export function labelledDialogue(lines: DialogueLine[]) {
  return lines
    .map(({ name, offscreen, note, text }) => {
      const marked = offscreen && !narration.test(name) && !narration.test(note ?? '') ? '（画外音）' : ''
      return name + marked + (note ?? '') + (name ? '：' : '') + text
    })
    .join('\n')
}

export function lineVoice(line: DialogueLine, cast: ReturnType<typeof castVoices>, fallback = 'Vivian') {
  const key = 'cast:' + voiceKey(line.name)
  return line.name && cast.has(key) ? key : fallback
}

const rate = 24000

// Read the actual PCM samples, including WAVs with LIST/JUNK metadata. Both
// local engines produce 24 kHz mono. Normalise other mono rates on import.
export function speechSamples(url: string) {
  const prefix = 'data:audio/wav;base64,'
  const invalid = Error('配音数据不完整或格式不符，请重新生成单声道 PCM WAV。')
  if (typeof url !== 'string' || !url.startsWith(prefix) || url.length > 16_000_000) throw invalid
  let raw: string
  try {
    raw = atob(url.slice(prefix.length))
  } catch {
    throw invalid
  }
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0))
  const view = new DataView(bytes.buffer)
  const u32 = (i: number) => view.getUint32(i, true)
  const u16 = (i: number) => view.getUint16(i, true)
  if (raw.length < 44 || !raw.startsWith('RIFF') || raw.slice(8, 12) !== 'WAVE' || u32(4) + 8 !== raw.length)
    throw invalid
  let hz = 0
  let start = 0
  let count = 0
  for (let i = 12; i + 8 <= raw.length;) {
    const size = u32(i + 4)
    const pos = i + 8
    if (pos + size > raw.length) throw invalid
    const tag = raw.slice(i, i + 4)
    if (tag === 'fmt ') {
      if (hz || size < 16 || u16(pos) !== 1 || u16(pos + 2) !== 1 || u16(pos + 14) !== 16) throw invalid
      hz = u32(pos + 4)
      if (hz < 8000 || hz > 48000 || u16(pos + 12) !== 2 || u32(pos + 8) !== 2 * hz) throw invalid
    } else if (tag === 'data') {
      if (start || !size || size % 2) throw invalid
      start = pos
      count = size / 2
    }
    i = pos + size + (size % 2)
  }
  if (!hz || !count) throw invalid
  const sample = (i: number) => view.getInt16(start + i * 2, true)
  let peak = 0
  for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(sample(i)))
  if (peak < 32) throw Error('本句配音无声或音量过低，请重新生成。')
  const threshold = Math.max(8, peak * 0.005)
  let first = 0
  let last = count
  while (Math.abs(sample(first)) < threshold) first++
  while (Math.abs(sample(last - 1)) < threshold) last--
  // Leave room for soft consonants. Remove only the outer silence, never
  // pauses within the sentence.
  first = Math.max(0, first - Math.round(hz * 0.03))
  last = Math.min(count, last + Math.round(hz * 0.03))
  const samples = new Int16Array(Math.round(((last - first) * rate) / hz))
  for (let i = 0; i < samples.length; i++) {
    const position = first + (i * hz) / rate
    const left = Math.floor(position)
    const a = sample(left)
    samples[i] = Math.round(a + (sample(Math.min(last - 1, left + 1)) - a) * (position - left))
  }
  return samples
}

export function wav(samples: Int16Array) {
  const data = new ArrayBuffer(44 + samples.byteLength)
  const view = new DataView(data)
  const tag = (index: number, s: string) =>
    new Uint8Array(data, index, s.length).set(new TextEncoder().encode(s))
  tag(0, 'RIFF')
  view.setUint32(4, data.byteLength - 8, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, samples.byteLength, true)
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true)
  return new Blob([data], { type: 'audio/wav' })
}

export async function dubTurns(
  project: Project,
  lines: VoicedLine[],
  seconds: number,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
  instruct?: (line: DialogueLine) => string,
): Promise<{ audio: Blob; turns: TimedLine[] }> {
  signal.throwIfAborted()
  if (!lines.length || lines.length > 24) throw Error('每个镜头请提供 1 至 24 段对白。')
  if (!(seconds > 0 && seconds <= 30)) throw Error('配音需要有效的镜头时长，最长 30 秒。')
  if (lines.some((l) => !l.text.trim() || l.text.length > 600)) throw Error('每句台词请填写 1 至 600 字。')
  const cast = castVoices(project)
  const parts: { line: VoicedLine; version: string; samples: Int16Array }[] = []
  const length = Math.floor(seconds * rate)
  let used = 0
  for (const line of lines) {
    signal.throwIfAborted()
    const profile = cast.get(line.voice)?.profile
    const request = await speechRequest(line.voice, profile, line.text, readDataURL, instruct?.(line))
    signal.throwIfAborted()
    const data = await api('sound', request, signal)
    signal.throwIfAborted()
    const samples = speechSamples(data)
    used += samples.length
    if (used > length)
      throw Error(
        '前 ' +
          (parts.length + 1) +
          ' 句配音已达 ' +
          (used / rate).toFixed(2) +
          ' 秒，超过本镜时长。请精简台词或延长镜头。',
      )
    parts.push({
      line: 'instruct' in request && request.instruct ? { ...line, instructed: true } : line,
      version: voiceVersion(line.voice, profile),
      samples,
    })
    progress(parts.length, lines.length)
  }
  signal.throwIfAborted()
  const gap = Math.min(rate * 0.12, Math.floor((length - used) / Math.max(1, parts.length - 1)))
  const mixed = new Int16Array(length)
  let cursor = 0
  const turns = parts.map(({ line, version, samples }) => {
    const start = cursor / rate
    mixed.set(samples, cursor)
    cursor += samples.length
    const end = cursor / rate
    cursor += gap
    return { ...line, voiceVersion: version, start, end }
  })
  return { audio: wav(mixed), turns }
}
