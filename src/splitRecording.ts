import { timedWords, wordKey, type TimedWord } from './shotTimeline.ts'

const rate = 24000
const hop = rate / 100 // 10 ms
const margin = 10 * hop
type Gap = { from: number; to: number; voiced: number }

function uncertain(reason: string): never {
  throw Error(reason + '，无法可靠分句。请将对白分成更小的组重试。')
}

// A gap stores a sample range and the cumulative count of voiced frames.
// The latter deliberately excludes all pauses, even when one sentence
// contains a longer dramatic silence than the gaps between sentences.
function pauses(samples: Int16Array, minFrames: number) {
  const levels = []
  for (let i = 0; i < samples.length; i += hop) {
    const stop = Math.min(samples.length, i + hop)
    let sum = 0
    for (let j = i; j < stop; j++) sum += samples[j] ** 2
    levels.push(Math.sqrt(sum / (stop - i)))
  }
  const sorted = levels.slice().sort((a, b) => a - b)
  const peak = sorted.at(-1) ?? 0
  if (peak < 24) uncertain('录音无声或音量过低')
  const speech = Math.max(peak * 0.1, sorted[Math.floor(sorted.length * 0.95)])
  const noise = sorted[Math.floor(sorted.length * 0.05)]
  // Cap the room-noise estimate for recordings with almost no silence.
  const threshold = Math.min(speech * 0.04, Math.max(5, speech * 0.018, noise * 2))
  const gaps: Gap[] = []
  let last = -1
  let voiced = 0
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] <= threshold) continue
    if (last < 0 || i - last - 1 >= minFrames) gaps.push({ from: (last + 1) * hop, to: i * hop, voiced })
    last = i
    voiced++
  }
  if (voiced < 5) uncertain('录音中没有足够的语音')
  gaps.push({ from: Math.min((last + 1) * hop, samples.length), to: samples.length, voiced })
  return gaps
}

function alignedCuts(texts: string[], words: TimedWord[], gaps: Gap[], duration: number) {
  const tokens = timedWords(words, { text: texts.join(''), start: 0, end: duration })?.filter((w) =>
    wordKey(w.text),
  )
  if (!tokens?.length) uncertain('逐词对齐与原文或录音时长不符')
  let index = 0
  const cuts = [gaps[0]]
  for (const text of texts.slice(0, -1)) {
    const key = wordKey(text)
    let read = ''
    while (read.length < key.length && index < tokens.length) read += wordKey(tokens[index++].text)
    if (read !== key || !tokens[index]) uncertain('逐词对齐缺少完整句界')
    const left = tokens[index - 1].end * rate
    const right = tokens[index].start * rate
    const middle = (left + right) / 2
    // Allow a small amount of aligner drift. Never slice a waveform at a
    // predicted word time unless there is an actual acoustic break.
    const candidates = gaps
      .slice(1, -1)
      .filter((g) => g.voiced > cuts.at(-1)!.voiced && g.from <= right + margin && g.to >= left - margin)
      .map((g) => ({ g, distance: Math.max(0, g.from - middle, middle - g.to) }))
      .sort((a, b) => a.distance - b.distance)
    if (!candidates.length || (candidates[1] && candidates[1].distance - candidates[0].distance < hop))
      uncertain('词界附近没有明确的停顿')
    cuts.push(candidates[0].g)
  }
  return [...cuts, gaps.at(-1)!]
}

// A rough syllable count only ranks observed pauses. It never supplies a
// cut time. Do not count English letters as individual Chinese syllables.
function weight(text: string) {
  const units =
    text
      .normalize('NFKC')
      .replace(/['’]/g, '')
      .match(/[a-z]+|[\p{L}\p{N}]/giu) ?? []
  return units.reduce((sum, unit) => sum + (unit.match(/[aeiouy]+/gi)?.length || 1), 0)
}

function acousticCuts(texts: string[], gaps: Gap[]) {
  if (texts.length === 1) return [gaps[0], gaps.at(-1)!]
  const candidates = gaps.slice(1, -1)
  if (candidates.length < texts.length - 1) uncertain('句间停顿不足')
  if (candidates.length > 300) uncertain('录音中存在过多零散停顿')
  const weights = texts.map(weight)
  const tail = gaps.at(-1)!
  const average = tail.voiced / weights.reduce((a, b) => a + b)
  // Dynamic programming over ordered gaps. Keep the best two complete
  // paths to each endpoint so a near tie anywhere in the group fails closed.
  type Path = { loss: number; cuts: Gap[] }
  let paths: Path[] = [{ loss: 0, cuts: [gaps[0]] }]
  for (const [i, size] of weights.entries()) {
    const next: Path[] = []
    for (const gap of i === weights.length - 1 ? [tail] : candidates) {
      const penalty = gap === tail ? 0 : 0.16 * Math.max(0, Math.log(rate / (gap.to - gap.from)))
      const best: Path[] = []
      for (const path of paths) {
        const frames = gap.voiced - path.cuts.at(-1)!.voiced
        const pace = frames / (average * size)
        if (frames < 5 || pace < 0.35 || pace > 3) continue
        const loss = path.loss + Math.log(pace) ** 2 + penalty
        if (best.length === 2 && loss >= best[1].loss) continue
        best.push({ loss, cuts: [...path.cuts, gap] })
        best.sort((a, b) => a.loss - b.loss)
        best.length = Math.min(2, best.length)
      }
      next.push(...best)
    }
    paths = next
  }
  if (!paths.length || (paths[1] && paths[1].loss - paths[0].loss < 0.055))
    uncertain('停顿与各句发声长度无法明确对应')
  return paths[0].cuts
}

/** Split one mono 24 kHz PCM take. Times use the original recording clock,
 * with an exclusive end. Keep up to 100 ms of quiet on each edge. */
export function splitRecording(samples: Int16Array, texts: string[], words?: TimedWord[]) {
  if (!texts.length || texts.length > 8 || texts.some((text) => !wordKey(text)))
    throw Error('每组需提供 1 至 8 句有效台词。')
  const gaps = pauses(samples, words?.length ? 3 : 12)
  const cuts = words?.length
    ? alignedCuts(texts, words, gaps, samples.length / rate)
    : acousticCuts(texts, gaps)
  return texts.map((_, i) => {
    const left = cuts[i]
    const right = cuts[i + 1]
    if (right.voiced - left.voiced < 5) uncertain('分句后存在过短的发声区间')
    const start = Math.max(left.to - margin, i ? Math.floor((left.from + left.to) / 2) : 0)
    const end = Math.min(
      right.from + margin,
      i === texts.length - 1 ? samples.length : Math.floor((right.from + right.to) / 2),
    )
    return { samples: samples.slice(start, end), start: start / rate, end: end / rate }
  })
}
