import type { Episode, Shot } from './types.ts'
import type { Subtitles } from './sound.ts'

const directions =
  /^(?:[△▲※]|[【\[]?(?:画面(?:与动作)?|动作(?:说明)?|转场|音效|声音|环境音效?|背景音(?:乐)?|运镜|镜头|音乐|音响|BGM|SFX)[：:\s】\]]|(?:action|music|sound effects?|camera|ambience)\s*:)/i
const silence =
  /^(?:[-—…]+|无(?:台词|对白|对话|旁白|人声|声音|声)?|没有(?:对白|台词|对话)|静默|沉默|仅(?:环境音|音效|音乐|背景音)|无声镜头|none|null|n\/a|no (?:dialogue|speech|lines)|silence)[。.!！\s]*$/i

function speech(text: string) {
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (directions.test(line.trim())) return ''
      const clean = line.replace(/【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\)/g, '').trim()
      if (directions.test(clean)) return ''
      const words = clean
        .replace(/^\p{L}[\p{L}\d·. '’-]{0,30}(?:：|(?<!\d):|:(?!\d))\s*/u, '')
        .split(/[△▲]/, 1)[0]
        .trim()
      return silence.test(words) || directions.test(words) ? '' : words
    })
    .filter(Boolean)
    .join('\n')
}

export function clipDuration(shot: Shot) {
  return shot.processed?.seconds || shot.quality?.duration || shot.seconds
}

export function subtitleFor(shot: Shot, settings?: Subtitles) {
  const edit = settings?.shots[shot.id]
  const spoken = speech(shot.dubbing?.text || '')
  const duration = clipDuration(shot)
  const start = edit?.start ?? 0
  const end = Math.min(edit?.end ?? duration, duration)
  return {
    text: edit?.text ?? (spoken || speech(shot.dialogue)),
    source: edit?.text !== undefined ? '手动编辑' : spoken ? '本镜配音' : '分镜对白',
    start: start >= 0 && start < end ? start : 0,
    end: end > 0 ? end : duration,
    duration,
  }
}

export type SubtitleCue = { text: string; start: number; end: number }

// Keep English words (including contractions and hyphenated names) together
// within the same 16-em width used for Chinese. Only split oversized tokens.
function wrapWords(row: string) {
  const result: string[] = []
  function charWidth(ch: string) {
    if (/[ilI.,'’! ]/.test(ch)) return 0.32
    if (/[MWmw]/.test(ch)) return 0.94
    if (/[A-Z]/.test(ch)) return 0.73
    return /[\x20-\x7e\u00c0-\u024f]/.test(ch) ? 0.58 : 1
  }
  let line = ''
  let used = 0
  function append(token: string, size: number) {
    if (used + size > 16 || line.length + token.length > 32) {
      if (line.trim()) result.push(line.trim())
      line = ''
      used = 0
    }
    if (!line && !token.trim()) return
    line += token
    used += size
  }
  for (const token of row.match(/\s+|[\x21-\x7e\u00c0-\u024f’‘“”]+|./gu) || []) {
    const size = Array.from(token).reduce((sum, ch) => sum + charWidth(ch), 0)
    if (size > 16 || token.length > 32) {
      for (const char of token) append(char, charWidth(char))
    } else append(token, size)
  }
  if (line.trim()) result.push(line.trim())
  return result
}

// Use one layout for the two-line player overlay, burned-in frames and SRT.
function lines(text: string) {
  return text.split(/\r?\n/).flatMap((row) => {
    if (/[a-z]/i.test(row)) return wrapWords(row.trim())
    const chars = Array.from(row.trim())
    const result: string[] = []
    while (chars.length) {
      let length = Math.min(chars.length, 16)
      if (chars.length > length) {
        const split = chars.slice(7, length).findLastIndex((c) => /[，。？！、；,.!?\s]/.test(c))
        if (split >= 0) length = split + 8
        else if (/[，。？！、；,.!?]/.test(chars[length])) length++
      }
      const part = chars.splice(0, length).join('').trim()
      if (part) result.push(part)
    }
    return result
  })
}

export function subtitleCues(shot: Shot, settings?: Subtitles): SubtitleCue[] {
  const edit = settings?.shots[shot.id]
  const turns = shot.dubbing?.dialogue?.turns
  if (turns?.length && edit?.text === undefined && edit?.start === undefined && edit?.end === undefined) {
    const duration = clipDuration(shot)
    return turns.flatMap(({ text, start, end }) =>
      start < duration ? splitCue({ text, start, end: Math.min(duration, end) }) : [],
    )
  }
  return splitCue(subtitleFor(shot, settings))
}

function splitCue({ text, start, end }: SubtitleCue): SubtitleCue[] {
  const rows = lines(text)
  const count = Math.ceil(rows.length / 2)
  const time = (i: number) => start + ((end - start) * i) / count
  return Array.from({ length: count }, (_, i) => ({
    text: rows.slice(i * 2, i * 2 + 2).join('\n'),
    start: time(i),
    end: time(i + 1),
  }))
}

function stamp(seconds: number) {
  const ms = Math.round(seconds * 1000)
  const part = (n: number) => String(Math.floor(n)).padStart(2, '0')
  return (
    [part(ms / 3600000), part((ms / 60000) % 60), part((ms / 1000) % 60)].join(':') +
    ',' +
    String(ms % 1000).padStart(3, '0')
  )
}

export function episodeSrt(episode: Episode) {
  let offset = 0
  const entries: string[] = []
  for (const shot of episode.shots) {
    for (const cue of subtitleCues(shot, episode.subtitles)) {
      entries.push(
        [
          String(entries.length + 1),
          stamp(offset + cue.start) + ' --> ' + stamp(offset + cue.end),
          cue.text.replaceAll('\n', '\r\n'),
        ].join('\r\n'),
      )
    }
    offset += clipDuration(shot)
  }
  return entries.join('\r\n\r\n')
}

export function drawSubtitle(c: CanvasRenderingContext2D, text: string) {
  if (!text) return
  const { width, height } = c.canvas
  const size = Math.min(width * 0.053, height * 0.066)
  const rows = text.split('\n')
  c.save()
  c.font = `600 ${size}px "Microsoft YaHei", sans-serif`
  c.lineJoin = 'round'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.strokeStyle = 'rgba(0,0,0,.9)'
  c.lineWidth = size * 0.16
  c.fillStyle = '#fff'
  rows.forEach((row, i) => {
    const y = height * 0.84 - (rows.length - i - 1) * size * 1.3
    c.strokeText(row, width / 2, y, width * 0.9)
    c.fillText(row, width / 2, y, width * 0.9)
  })
  c.restore()
}

export function cueAt(cues: SubtitleCue[], seconds: number) {
  return cues.find((cue) => seconds >= cue.start && seconds < cue.end)?.text || ''
}
