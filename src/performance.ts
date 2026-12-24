import type { Shot } from './types.ts'
import type { Dubbing } from './sound.ts'

export const deliveries = {
  neutral: '原声',
  startled: '惊慌 · 先惊后急',
  urgent: '急切 · 连续呼喊',
  excited: '兴奋 · 轻快上扬',
  tender: '轻声 · 克制收尾',
  questioning: '疑惑 · 尾音上扬',
  angry: '愤怒 · 强调重音',
}
export type Delivery = keyof typeof deliveries
export type DeliveryChoice = Delivery | 'auto'
export function validDelivery(v: unknown): v is Delivery {
  return typeof v === 'string' && Object.hasOwn(deliveries, v)
}

function emotion(text: string): Delivery | undefined {
  if (
    /先惊后急|惊慌|恐惧|慌张|吓一跳|惊叫|吓坏|惊恐|惊呼|惊醒|断了|断裂|绷断|崩断|失控|救命|panic|terrified|startled|snapp?ed|broke[n]?|help!|whoa\b/i.test(
      text,
    )
  )
    return 'startled'
  if (/愤怒|怒吼|怒斥|暴怒|angry|furious/i.test(text)) return 'angry'
  if (/低声|轻声|温柔|呢喃|耳语|悄声|哽咽|whisper|softly|gentl[ey]/i.test(text)) return 'tender'
  if (/急促|急切|喊叫|呼喊|快跑|停下|小心|赶快|别过来|快点|hurry|watch out|stop!|run!|urgent/i.test(text))
    return 'urgent'
  if (/开心|欢呼|大笑|兴奋|雀跃|欢快|excited|hooray/i.test(text)) return 'excited'
  if (/疑惑|困惑|反问|不解|confused|puzzled/i.test(text)) return 'questioning'
  if (/平静|平淡|平稳|平常|冷静|calmly/i.test(text)) return 'neutral'
}
export function deliveryFor(
  shot: Pick<Shot, 'description' | 'dialogue' | 'audit' | 'voiceDirection'>,
  text: string,
  narration: boolean,
  selected: DeliveryChoice = 'auto',
  note = '',
): Delivery {
  if (validDelivery(selected)) return selected
  const stage = emotion(note)
  if (stage) return stage
  if (narration) return 'neutral'
  const intended = emotion(shot.voiceDirection ?? '')
  if (intended) return intended
  return (
    emotion(text) ??
    shot.audit?.delivery ??
    emotion(shot.description) ??
    (/[?？]/.test(text) ? 'questioning' : /[!！]/.test(text) ? 'excited' : 'neutral')
  )
}

export function spokenText(text: string) {
  const notes = text.match(/【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\)/g) ?? []
  return { text: notes.reduce((t, n) => t.replace(n, ''), text).trim(), note: notes.join(' ') }
}

// Spoken words never include the direction or the translated subtitle.
export function speechDirection(
  s: Shot,
  line: { name: string; text: string; offscreen: boolean; note?: string },
  choice: DeliveryChoice,
) {
  const direction = voiceNote(s.voiceDirection, line.name)
  const note = (line.note ?? '').replace(/【(?:中文|英文)字幕[：:][^】]*】/g, '')
  const tone = deliveryFor({ ...s, voiceDirection: direction }, line.text, line.offscreen, choice, note)
  if (choice !== 'auto') return tone === 'neutral' ? '自然平稳地朗读。' : deliveries[tone]
  return [deliveries[tone], note, direction, voiceNote(s.intonation, line.name)]
    .filter(Boolean)
    .join('，')
    .slice(0, 240)
}

export async function actDialogue(
  shot: Shot,
  dub: Dubbing,
  choice: DeliveryChoice,
  note = '',
  fresh = false,
): Promise<Dubbing> {
  const original = dub.dry ?? dub.audio
  const direction = note || dub.deliveryNote || spokenText(shot.dialogue).note
  const intonation = choice === 'auto' ? shot.intonation : undefined
  const parts = dub.dialogue?.turns.map((turn) => ({
    start: turn.start,
    end: turn.end,
    intonation:
      turn.offscreen || choice !== 'auto' || (fresh && turn.instructed)
        ? undefined
        : (voiceContour(voiceNote(shot.voiceDirection, turn.name)) ?? intonation),
    delivery:
      fresh && turn.instructed
        ? ('neutral' as const)
        : deliveryFor(
            { ...shot, voiceDirection: voiceNote(shot.voiceDirection, turn.name) },
            turn.text,
            turn.offscreen,
            choice,
            turn.note,
          ),
  })) ?? [
    {
      start: 0,
      end: Infinity,
      intonation: dub.narration || (fresh && dub.instructed) ? undefined : intonation,
      delivery:
        fresh && dub.instructed
          ? ('neutral' as const)
          : deliveryFor(shot, dub.text, dub.narration, choice, direction),
    },
  ]
  const audio = await shapeSpeech(original, parts)
  return {
    ...dub,
    delivery: choice,
    deliveryNote: dub.dialogue ? undefined : direction,
    audio,
    dry: audio === original ? undefined : original,
  }
}

// Relative semitones and gain in dB. Each phrase has a different contour.
// The PCM stays on the original sample clock, including gaps and speaker changes.
export function expression(mode: Delivery, phase: number, phrase: number) {
  const t = Math.min(1, Math.max(0, phase))
  const stress = Math.sin(Math.PI * Math.pow(t, 0.74))
  switch (mode) {
    case 'startled': {
      // A quick intake and sharp fall on the first exclamation, followed by
      // a second accent. After a pause the speaker calls out with more force.
      const peak = (center: number, width: number) => Math.exp(-(((t - center) / width) ** 2))
      if (phrase === 0) {
        const shock = peak(0.19, 0.15),
          warning = peak(0.72, 0.14)
        return [0.18 + 4.3 * shock + 2.55 * warning - 1.35 * t, -0.6 + 5.4 * shock + 3.8 * warning - 1.6 * t]
      }
      const call = peak(0.26, 0.19),
        repeat = peak(0.73, 0.14)
      return [0.6 + 2.45 * call + 4.35 * repeat - 1.25 * t, 0.6 + 2.3 * call + 4.9 * repeat - 1.2 * t]
    }
    case 'urgent':
      return [1.15 + 1.8 * stress - 1.8 * t + (phrase % 2) * 0.52, 1.55 + 2.2 * stress - t]
    case 'angry':
      return [0.7 + 1.5 * stress - 2.1 * t, 2.1 + 2.4 * stress - 2 * t]
    case 'excited':
      return [0.18 + 1.5 * stress + 0.75 * t, 1.55 * stress + 0.5]
    case 'tender':
      return [0.32 * stress - 1.04 * t, -1.7 - 1.4 * t]
    case 'questioning':
      return [-0.32 + 2.7 * t * t + 0.27 * stress, 0.6 * stress + 1.1 * t]
    default:
      return [0, 0]
  }
}

export function voiceNote(notes: string | undefined, name: string) {
  if (!notes || !name) return notes
  const parts = notes.split(/[；;\n]/).map((s) => s.trim())
  const byName = parts.find((s) => s.startsWith(name + '：') || s.startsWith(name + ':'))
  return byName?.slice(name.length + 1) ?? (parts.some((s) => /^[^：:]{1,16}[：:]/.test(s)) ? '' : notes)
}
export function voiceContour(text?: string) {
  return text?.match(/先扬后落|先降后扬|上扬|下落/)?.[0]
}
export function pitchBend(contour: string | undefined, t: number) {
  const u = Math.min(1, Math.max(0, t))
  if (contour === '上扬') return 2.3 * u * u
  if (contour === '下落') return -2.1 * u * u
  if (contour === '先扬后落') return 1.5 * Math.sin(Math.PI * u) - 1.3 * u
  if (contour === '先降后扬') return -1.4 * Math.sin(Math.PI * u) + 1.65 * u
  return 0
}
type Part = { start: number; end: number; delivery: Delivery; intonation?: string }
const bound = (x: number) => Math.min(1, Math.max(0, x))

// A coarse pitch contour over voiced frames. Do not infer pronunciation or
// emotion from a register, or count pauses as zero-Hz notes.
export function pitchEvidence(x: Float32Array, hz: number) {
  if (!Number.isFinite(hz) || hz < 8000) return
  const values: number[] = []
  const hop = Math.round(hz * 0.03)
  for (let at = hop; at + hop <= x.length; at += hop) {
    let power = 0
    for (let i = at - (hop >> 1); i < at + (hop >> 1); i++) power += x[i] * x[i]
    if (power / hop < 0.000025) continue
    const lag = period(x, at, hz)
    if (lag) values.push(hz / lag)
  }
  if (values.length < 9) return
  return [0, 1, 2].map((i) => {
    const chunk = values
      .slice(Math.floor((i * values.length) / 3), Math.floor(((i + 1) * values.length) / 3))
      .sort((a, b) => a - b)
    return Math.round(chunk[Math.floor(chunk.length / 2)])
  })
}
// Use only periodic windows, preserving consonants, breaths and pauses.
function period(x: Float32Array, at: number, hz: number) {
  const lo = Math.round(hz / 480),
    hi = Math.round(hz / 77)
  const stride = Math.max(1, Math.round(hz / 7200))
  const half = Math.round(0.01 * hz)
  if (at < half + hi || at + half >= x.length) return 0
  let best = 0,
    lag = 0,
    last = 0
  for (let n = lo; n <= hi; n += stride) {
    let a = 0,
      b = 0,
      c = 0
    for (let j = at - half; j < at + half; j += stride) {
      const p = x[j],
        q = x[j - n]
      a += p * p
      b += q * q
      c += p * q
    }
    const similarity = c / Math.sqrt(a * b + 1e-12)
    if (similarity > best) {
      best = similarity
      lag = n
    }
    if (best > 0.78 && last > similarity && n - lag >= stride * 2) break
    last = similarity
  }
  return best > 0.61 ? lag : 0
}

function perform(x: Float32Array, channels: Float32Array[], hz: number, mode: Delivery, contour?: string) {
  const hop = Math.round(hz * 0.01)
  const levels = Array.from({ length: Math.ceil(x.length / hop) }, (_, k) => {
    let sum = 0
    for (let i = k * hop; i < Math.min(x.length, (k + 1) * hop); i++) sum += x[i] * x[i]
    return Math.sqrt(sum / hop)
  })
  const floor = Math.max(0.002, levels.reduce((a, b) => Math.max(a, b), 0) * 0.056)
  const spans: number[][] = []
  levels.forEach((v, k) => {
    if (v < floor) return
    const s = spans.at(-1)
    if (!s || k - s[1] > 7) spans.push([k, k + 1])
    else s[1] = k + 1
  })
  const accum = channels.map(() => new Float32Array(x.length))
  const weights = new Float32Array(x.length)
  const gains = new Float32Array(x.length).fill(1)
  for (const [phrase, [first, end]] of spans.entries()) {
    const begin = first * hop,
      stop = Math.min(x.length, end * hop)
    if (stop - begin < hop * 3) continue
    const shape = (i: number) => {
      const phase = (i - begin) / (stop - begin)
      const [pitch, gain] = expression(mode, phase, phrase)
      // Apply a line contour over the entire turn; a new voiced syllable
      // must not restart a rise/fall or move the timing of a pause.
      const u = (i - spans[0][0] * hop) / Math.max(1, spans[spans.length - 1][1] * hop - spans[0][0] * hop)
      return [Math.max(-5, Math.min(6, pitch + pitchBend(contour, u))), gain]
    }
    for (let i = begin; i < stop; i++) {
      const fade = bound(Math.min(i - begin, stop - i) / (hop * 1.5))
      gains[i] = 10 ** ((shape(i)[1] * fade) / 20)
    }
    const periods = levels.slice(first, end).map((l, k) => (l > floor ? period(x, (k + first) * hop, hz) : 0))
    // Pitch synchronous overlap-add. Use the nearest source epoch for every
    // new epoch so pitch movement cannot advance later syllables.
    let prev = 0,
      src = 0
    for (let dst = begin; dst < stop;) {
      const length = periods[Math.floor((dst - begin) / hop)]
      if (!length) {
        prev = 0
        dst += hop
        continue
      }
      if (!prev || Math.abs(length - prev) > 0.22 * prev) src = dst
      while (src + length / 2 < dst) src += length
      const center = Math.round(dst),
        origin = Math.round(src)
      for (let j = -length + 1; j < length; j++) {
        const a = origin + j,
          b = center + j
        if (a < begin || a >= stop || b < begin || b >= stop) continue
        const w = 0.5 + 0.5 * Math.cos((j * Math.PI) / length)
        weights[b] += w
        for (let c = 0; c < channels.length; c++) accum[c][b] += w * channels[c][a]
      }
      prev = length
      dst += length / 2 ** (shape(dst)[0] / 12)
    }
  }
  channels.forEach((samples, c) => {
    for (let i = 0; i < x.length; i++) {
      const mix = bound((weights[i] - 0.18) / 0.6)
      const value = mix ? (1 - mix) * samples[i] + (mix * accum[c][i]) / weights[i] : samples[i]
      const level = value * gains[i]
      samples[i] =
        Math.abs(level) < 0.83
          ? level
          : Math.sign(level) * (0.83 + 0.16 * Math.tanh((Math.abs(level) - 0.83) / 0.16))
    }
  })
}

// Only edit isolated, local PCM speech. Never pass a mixed track or a reference recording.
export async function shapeSpeech(audio: Blob, parts: Part[]) {
  if (!parts.some((p) => p.delivery !== 'neutral' || pitchBend(p.intonation, 1) !== 0)) return audio
  const buf = await audio.arrayBuffer()
  const v = new DataView(buf)
  const fail = Error('语气处理需要单声道或双声道 PCM 16 位 WAV 配音。')
  if (v.byteLength < 44 || v.getUint32(0) !== 0x52494646 || v.getUint32(8) !== 0x57415645) throw fail
  let hz = 0,
    n = 0,
    offset = 0,
    length = 0
  for (let j = 12; j + 8 <= buf.byteLength;) {
    const id = v.getUint32(j),
      size = v.getUint32(j + 4, true)
    j += 8
    if (j + size > buf.byteLength) throw fail
    if (id === 0x666d7420) {
      if (size < 16 || v.getUint16(j, true) !== 1 || v.getUint16(j + 14, true) !== 16) throw fail
      n = v.getUint16(j + 2, true)
      hz = v.getUint32(j + 4, true)
    } else if (id === 0x64617461) {
      offset = j
      length = size
      break
    }
    j += size + (size & 1)
  }
  if (!offset || !length || hz < 8000 || hz > 48000 || ![1, 2].includes(n) || length % (2 * n)) throw fail
  const pcm = new Int16Array(buf, offset, length / 2)
  let previous = 0
  for (const { start, end, delivery, intonation } of parts) {
    if (!(start >= previous && end > start) || !validDelivery(delivery)) throw fail
    previous = end
    if (delivery === 'neutral' && !pitchBend(intonation, 1)) continue
    const first = Math.round(start * hz),
      last = Math.min(pcm.length / n, Math.round(end * hz))
    if (last <= first) continue
    const channels = Array.from({ length: n }, (_, c) =>
      Float32Array.from({ length: last - first }, (_, j) => pcm[(j + first) * n + c] / 32768),
    )
    const mono = channels.length === 1 ? channels[0] : channels[0].map((s, i) => (s + channels[1][i]) / 2)
    perform(mono, channels, hz, delivery, intonation)
    channels.forEach((s, c) => s.forEach((val, j) => (pcm[(j + first) * n + c] = Math.round(val * 32768))))
  }
  return new Blob([buf], { type: 'audio/wav' })
}
