export type LyricLine = { start: number; end: number; text: string }
export type AudioSection = {
  label: string
  start: number
  end: number
  energy: 'low' | 'medium' | 'high'
  peakBeat?: number
}
export type AudioHit = {
  time: number
  strength: number
  kind: 'downbeat' | 'accent' | 'drop'
}
export type AudioPlan = {
  fileName: string
  duration: number
  bpm: number
  beatInterval: number
  beats: number[]
  hits: AudioHit[]
  sections: AudioSection[]
  lyrics?: string
  timedLyrics?: LyricLine[]
  mood: string
}

const maxAudioBytes = 50 * 1024 * 1024
const maxAudioSeconds = 600
const minAudioSeconds = 3
const maxLyricsLength = 20_000
const hopSeconds = 0.02
const envelopeFps = Math.round(1 / hopSeconds)

const round1 = (n: number) => Math.round(n * 10) / 10
const round2 = (n: number) => Math.round(n * 100) / 100

export function formatTimecode(seconds: number, fraction = false): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const mins = Math.floor(safe / 60)
  const rem = safe - mins * 60
  const whole = Math.floor(rem)
  const frac = fraction ? '.' + Math.floor((rem - whole) * 10) : ''
  return `${mins}:${String(whole).padStart(2, '0')}${frac}`
}

export function parseLyrics(raw: string, duration: number): { lyrics?: string; timedLyrics?: LyricLine[] } {
  const cleaned = raw.replace(/\r\n?/g, '\n').trim().slice(0, maxLyricsLength)
  if (!cleaned) return {}
  let offsetSeconds = 0
  const offsetMatch = cleaned.match(/^\s*\[offset\s*:\s*([+-]?\d+)\s*\]/im)
  if (offsetMatch) {
    const ms = Number(offsetMatch[1])
    if (Number.isFinite(ms) && Math.abs(ms) <= 60_000) offsetSeconds = ms / 1000
  }
  const entries: { start: number; text: string }[] = []
  const tagPattern = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
  for (const line of cleaned.split('\n')) {
    const tags = [...line.matchAll(tagPattern)]
    if (!tags.length) continue
    const text = line.replace(tagPattern, '').trim()
    if (!text) continue
    for (const m of tags) {
      const minutes = Number(m[1])
      const secs = Number(m[2])
      const sub = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0
      const time = Math.max(0, round2(minutes * 60 + secs + sub - offsetSeconds))
      if (time <= duration + 1) entries.push({ start: Math.min(round2(duration), time), text })
    }
  }
  if (!entries.length) {
    const plain = cleaned
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^\[(?:ti|ar|al|by|re|ve|offset):[^\]]*\]$/i.test(l))
      .join('\n')
    return plain ? { lyrics: plain } : {}
  }
  entries.sort((a, b) => a.start - b.start)
  const timedLyrics: LyricLine[] = entries.map((entry, i) => {
    const nextStart = entries[i + 1]?.start
    const end =
      nextStart !== undefined && nextStart > entry.start
        ? round2(Math.min(duration, nextStart))
        : round2(Math.min(duration, entry.start + 6))
    return { start: entry.start, end: Math.max(entry.start, end), text: entry.text }
  })
  return {
    lyrics: timedLyrics.map((l) => l.text).join('\n'),
    timedLyrics,
  }
}

function percentile(values: Float32Array, p: number): number {
  if (!values.length) return 0
  const copy = Array.from(values).sort((a, b) => a - b)
  const idx = Math.min(copy.length - 1, Math.max(0, Math.floor((copy.length - 1) * p)))
  return copy[idx]
}

function estimateTempo(onset: Float32Array): { bpm: number; period: number } {
  const minLag = Math.max(2, Math.round((envelopeFps * 60) / 185))
  const maxLag = Math.min(Math.floor(onset.length / 2), Math.round((envelopeFps * 60) / 65))
  if (maxLag <= minLag) return { bpm: 100, period: 0.6 }
  let energySum = 0
  for (let i = 0; i < onset.length; i++) energySum += onset[i] * onset[i]
  if (energySum < 1e-6) return { bpm: 100, period: 0.6 }

  const raw = new Float64Array(maxLag + 2)
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0
    const limit = onset.length - lag
    for (let i = 0; i < limit; i++) sum += onset[i] * onset[i + lag]
    raw[lag] = sum / Math.max(1, limit)
  }

  let bestLag = Math.round((envelopeFps * 60) / 120)
  let bestScore = -1
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * envelopeFps) / lag
    const prior = 0.86 + 0.14 * Math.exp(-0.5 * ((bpm - 118) / 44) ** 2)
    const doubleLag = lag * 2
    const harmonic = doubleLag <= maxLag ? raw[doubleLag] * 0.4 : 0
    const score = (raw[lag] + harmonic) * prior
    if (score > bestScore) {
      bestScore = score
      bestLag = lag
    }
  }
  if (bestScore <= 1e-8) return { bpm: 100, period: 0.6 }

  // Parabolic interpolation around bestLag for sub-frame precision.
  const prev = raw[bestLag - 1] ?? raw[bestLag]
  const curr = raw[bestLag]
  const next = raw[bestLag + 1] ?? raw[bestLag]
  const denom = prev - 2 * curr + next
  const shift = Math.abs(denom) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (0.5 * (prev - next)) / denom)) : 0
  const refinedLag = bestLag + shift
  const bpm = Math.max(60, Math.min(190, Math.round((60 * envelopeFps) / refinedLag)))
  return { bpm, period: 60 / bpm }
}

function buildBeatGrid(onset: Float32Array, duration: number, period: number): number[] {
  const steps = 24
  let bestPhase = 0
  let bestScore = -1
  for (let s = 0; s < steps; s++) {
    const phase = (s / steps) * period
    let score = 0
    for (let t = phase; t < duration; t += period) {
      const center = Math.round(t * envelopeFps)
      let local = 0
      for (let d = -1; d <= 1; d++) {
        const idx = center + d
        if (idx >= 0 && idx < onset.length) local = Math.max(local, onset[idx])
      }
      score += local
    }
    if (score > bestScore) {
      bestScore = score
      bestPhase = phase
    }
  }
  const beats: number[] = []
  for (let t = bestPhase; t < duration - 0.05; t += period) {
    beats.push(round2(t))
  }
  return beats
}

function meanRange(arr: Float32Array, start: number, end: number): number {
  const a = Math.max(0, start)
  const b = Math.min(arr.length, end)
  if (b <= a) return 0
  let s = 0
  for (let i = a; i < b; i++) s += arr[i]
  return s / (b - a)
}

function detectHits(
  onset: Float32Array,
  rms: Float32Array,
  beats: number[],
  period: number,
  duration: number,
): AudioHit[] {
  const candidates: AudioHit[] = []
  const halfWin = Math.round(2.5 * envelopeFps)
  const minGapFrames = Math.max(12, Math.round(Math.max(0.7, period * 0.85) * envelopeFps))
  let lastPeak = -minGapFrames

  for (let i = 2; i < onset.length - 2; i++) {
    const val = onset[i]
    if (val <= 0.08) continue
    if (val < onset[i - 1] || val < onset[i + 1] || val < onset[i - 2] || val < onset[i + 2]) continue
    const wStart = Math.max(0, i - halfWin)
    const wEnd = Math.min(onset.length, i + halfWin)
    let sum = 0
    for (let k = wStart; k < wEnd; k++) sum += onset[k]
    const mean = sum / Math.max(1, wEnd - wStart)
    let sq = 0
    for (let k = wStart; k < wEnd; k++) sq += (onset[k] - mean) ** 2
    const std = Math.sqrt(sq / Math.max(1, wEnd - wStart))
    if (val < mean + Math.max(0.06, std * 1.15)) continue

    if (i - lastPeak < minGapFrames) {
      const prev = candidates.at(-1)
      if (prev && val > prev.strength) {
        candidates.pop()
      } else {
        continue
      }
    }
    lastPeak = i
    const rawTime = i * hopSeconds
    // Snap softly to a nearby beat grid point if within 60ms.
    let time = round2(rawTime)
    let beatIdx = -1
    for (let b = 0; b < beats.length; b++) {
      if (Math.abs(beats[b] - rawTime) <= 0.06) {
        time = beats[b]
        beatIdx = b
        break
      }
    }
    const beforeEnergy = meanRange(rms, i - envelopeFps * 2, i - 2)
    const afterEnergy = meanRange(rms, i, i + envelopeFps * 2)
    const isDrop = afterEnergy > 0.45 && afterEnergy >= beforeEnergy * 1.38 + 0.08
    const kind: AudioHit['kind'] = isDrop
      ? 'drop'
      : beatIdx >= 0 && beatIdx % 4 === 0 && val >= 0.4
        ? 'downbeat'
        : 'accent'
    candidates.push({ time, strength: val, kind })
  }

  if (!candidates.length) {
    // Fallback to regular 4-beat bar downbeats when audio is very smooth (e.g., ambient pad).
    const fallback: AudioHit[] = []
    for (let i = 0; i < beats.length; i += 4) {
      if (beats[i] < duration - 0.5) fallback.push({ time: beats[i], strength: 0.6, kind: 'downbeat' })
    }
    return fallback.slice(0, 48)
  }

  const maxVal = Math.max(...candidates.map((c) => c.strength), 1e-6)
  const normalized = candidates.map((c) => ({
    ...c,
    strength: round2(Math.max(0.2, Math.min(1, c.strength / maxVal))),
  }))

  const maxHits = 60
  if (normalized.length <= maxHits) return normalized
  const drops = normalized.filter((h) => h.kind === 'drop')
  const rest = normalized
    .filter((h) => h.kind !== 'drop')
    .sort((a, b) => b.strength - a.strength)
    .slice(0, Math.max(0, maxHits - drops.length))
  return [...drops, ...rest].sort((a, b) => a.time - b.time)
}

function detectSections(rms: Float32Array, beats: number[], hits: AudioHit[], duration: number): AudioSection[] {
  const desired = duration < 15 ? 2 : duration < 40 ? 3 : duration < 95 ? 5 : duration < 190 ? 6 : 8
  const minSegSec = Math.max(3.5, Math.min(16, duration / (desired + 1.5)))
  const winFrames = Math.max(10, Math.round(Math.min(4, minSegSec * 0.45) * envelopeFps))
  const boundaries: number[] = [0]

  // Greedy novelty peaks for energy transitions.
  const novelty = new Float32Array(rms.length)
  for (let i = winFrames; i < rms.length - winFrames; i++) {
    const pre = meanRange(rms, i - winFrames, i)
    const post = meanRange(rms, i, i + winFrames)
    novelty[i] = Math.abs(post - pre)
  }
  const picked: number[] = []
  const minFrames = Math.round(minSegSec * envelopeFps)
  for (let n = 0; n < desired - 1; n++) {
    let bestIdx = -1
    let bestVal = 0.05
    for (let i = minFrames; i < rms.length - minFrames; i++) {
      if (picked.some((p) => Math.abs(p - i) < minFrames)) continue
      if (novelty[i] > bestVal) {
        bestVal = novelty[i]
        bestIdx = i
      }
    }
    if (bestIdx < 0) break
    picked.push(bestIdx)
  }
  picked.sort((a, b) => a - b)

  for (const idx of picked) {
    let t = idx * hopSeconds
    // Snap boundary to nearest drop hit or beat within 0.6s for musical phrasing.
    const drop = hits.find((h) => h.kind === 'drop' && Math.abs(h.time - t) <= 0.8)
    if (drop) t = drop.time
    else if (beats.length) {
      let closest = beats[0]
      for (const b of beats) {
        if (Math.abs(b - t) < Math.abs(closest - t)) closest = b
      }
      if (Math.abs(closest - t) <= 0.6) t = closest
    }
    const prev = boundaries.at(-1)!
    if (t - prev >= 3 && duration - t >= 3) boundaries.push(round1(t))
  }

  // Ensure even very steady tracks still get clean structural pacing segments.
  if (boundaries.length === 1 && duration >= 12) {
    const count = duration < 35 ? 3 : duration < 90 ? 4 : 6
    const step = duration / count
    for (let i = 1; i < count; i++) boundaries.push(round1(step * i))
  }
  boundaries.push(round1(duration))

  const rawSegments = boundaries.slice(0, -1).map((start, i) => {
    const end = boundaries[i + 1]
    const avg = meanRange(rms, Math.round(start * envelopeFps), Math.round(end * envelopeFps))
    const sectionHits = hits.filter((h) => h.time >= start && h.time < end)
    const peak = sectionHits.reduce<AudioHit | undefined>(
      (best, h) => (!best || h.strength > best.strength ? h : best),
      undefined,
    )
    const hasDrop = sectionHits.some((h) => h.kind === 'drop')
    return { start, end, avg, peakBeat: peak?.time, hasDrop }
  })

  const minAvg = Math.min(...rawSegments.map((s) => s.avg))
  const maxAvg = Math.max(...rawSegments.map((s) => s.avg))
  const span = Math.max(0.08, maxAvg - minAvg)

  const energies: ('low' | 'medium' | 'high')[] = rawSegments.map((s) => {
    const rel = (s.avg - minAvg) / span
    if (rel >= 0.65 || (s.hasDrop && rel >= 0.45)) return 'high'
    if (rel <= 0.3) return 'low'
    return 'medium'
  })

  return rawSegments.map((s, i) => {
    const energy = energies[i]
    let label = '主歌推进'
    if (i === 0 && energy !== 'high') label = '前奏铺垫'
    else if (i === rawSegments.length - 1 && rawSegments.length >= 3 && energy !== 'high') label = '尾声收束'
    else if (energy === 'high') label = s.hasDrop ? '副歌爆发' : '情绪高潮'
    else if (i > 0 && energies[i - 1] === 'high' && energies[i + 1] === 'high') label = '间奏过渡'
    else if (energy === 'low') label = '静谧留白'
    else if (energies[i + 1] === 'high') label = '蓄势推进'
    return {
      label,
      start: s.start,
      end: s.end,
      energy,
      ...(s.peakBeat !== undefined ? { peakBeat: s.peakBeat } : {}),
    }
  })
}

function describeMood(bpm: number, sections: AudioSection[], hits: AudioHit[]): string {
  const pace = bpm >= 132 ? '快节奏强律动' : bpm >= 98 ? '中速律动' : '舒缓抒情节奏'
  const drops = hits.filter((h) => h.kind === 'drop').length
  const highs = sections.filter((s) => s.energy === 'high').length
  const dynamic =
    drops > 0
      ? `含 ${drops} 处明显爆发点，适合重拍硬切与高能转场`
      : highs > 0
        ? `起伏清晰（${highs} 段高能区），适合随能量推进切景`
        : '整体平稳连贯，适合长镜头推拉与柔和叠化转场'
  return `${pace}（约 ${bpm} BPM），${dynamic}`
}

export function analyzeAudioSamples(
  samples: Float32Array,
  sampleRate: number,
  options: { fileName?: string; lyrics?: string } = {},
): AudioPlan {
  if (!samples.length || !(sampleRate >= 8000)) throw Error('无法读取有效的音频采样数据。')
  const duration = round1(samples.length / sampleRate)
  if (duration < minAudioSeconds) throw Error(`音频时长需至少 ${minAudioSeconds} 秒。`)
  if (duration > maxAudioSeconds) throw Error(`单次音频成片最长支持 ${maxAudioSeconds / 60} 分钟。`)

  const hop = Math.max(1, Math.round(sampleRate * hopSeconds))
  const frames = Math.max(1, Math.floor(samples.length / hop))
  const rms = new Float32Array(frames)
  const lowRms = new Float32Array(frames)

  // 1-pole low-pass filter (~220 Hz) to emphasize kick/bass percussion.
  const alpha = 1 - Math.exp((-2 * Math.PI * 220) / sampleRate)
  let lp = 0
  for (let f = 0; f < frames; f++) {
    const start = f * hop
    const end = Math.min(samples.length, start + hop)
    let sumSq = 0
    let lowSq = 0
    for (let i = start; i < end; i++) {
      const x = samples[i]
      lp += alpha * (x - lp)
      sumSq += x * x
      lowSq += lp * lp
    }
    const len = Math.max(1, end - start)
    rms[f] = Math.sqrt(sumSq / len)
    lowRms[f] = Math.sqrt(lowSq / len)
  }

  const rmsScale = Math.max(1e-5, percentile(rms, 0.95))
  const lowScale = Math.max(1e-5, percentile(lowRms, 0.95))
  for (let f = 0; f < frames; f++) {
    rms[f] = Math.min(1.5, rms[f] / rmsScale)
    lowRms[f] = Math.min(1.5, lowRms[f] / lowScale)
  }

  const onset = new Float32Array(frames)
  for (let f = 1; f < frames; f++) {
    const fullDiff = Math.max(0, rms[f] - rms[f - 1])
    const lowDiff = Math.max(0, lowRms[f] - lowRms[f - 1])
    const base = meanRange(rms, f - 6, f)
    const rise = Math.max(0, rms[f] - base)
    onset[f] = fullDiff * 0.55 + lowDiff * 0.75 + rise * 0.35
  }

  const { bpm, period } = estimateTempo(onset)
  const beats = buildBeatGrid(onset, duration, period)
  const hits = detectHits(onset, rms, beats, period, duration)
  const sections = detectSections(rms, beats, hits, duration)
  const parsedLyrics = options.lyrics ? parseLyrics(options.lyrics, duration) : {}
  const compactBeats = beats.length > 160 ? beats.filter((_, i) => i % 2 === 0) : beats

  return {
    fileName: (options.fileName || '未命名音频').trim().slice(0, 120),
    duration,
    bpm,
    beatInterval: round2(period),
    beats: compactBeats,
    hits,
    sections,
    ...parsedLyrics,
    mood: describeMood(bpm, sections, hits),
  }
}

export async function analyzeAudioFile(file: File, lyrics?: string): Promise<{ audio: Blob; plan: AudioPlan }> {
  if (file.size <= 0) throw Error('音频文件为空，请重新选择。')
  if (file.size > maxAudioBytes) throw Error('音频文件超过 50 MB，请压缩后再试。')
  const AudioCtx = window.AudioContext
  if (!AudioCtx) throw Error('当前环境不支持音频解码，请更新浏览器或 WebView2 运行时。')
  const ctx = new AudioCtx()
  try {
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer())
    const length = buffer.length
    const channels = buffer.numberOfChannels
    const mono = new Float32Array(length)
    for (let ch = 0; ch < channels; ch++) {
      const data = buffer.getChannelData(ch)
      for (let i = 0; i < length; i++) mono[i] += data[i] / channels
    }
    const plan = analyzeAudioSamples(mono, buffer.sampleRate, { fileName: file.name, lyrics })
    return { audio: file, plan }
  } catch (err) {
    if (err instanceof Error && /音频|解码|时长/.test(err.message)) throw err
    throw Error('无法解码该音频文件，请使用 MP3、WAV、M4A、OGG 或 FLAC 格式。')
  } finally {
    await ctx.close().catch(() => {})
  }
}

export function audioPlanSummary(plan: AudioPlan): string {
  const parts = [
    formatTimecode(plan.duration),
    `${plan.bpm} BPM`,
    `${plan.sections.length} 个段落`,
    `${plan.hits.length} 个踩点`,
  ]
  if (plan.timedLyrics?.length) parts.push(`${plan.timedLyrics.length} 句时间轴歌词`)
  else if (plan.lyrics) parts.push('含文本歌词')
  return parts.join(' · ')
}

export function shotAudioCueInfo(plan: AudioPlan, start: number, seconds: number) {
  const end = start + seconds
  const mid = start + seconds / 2
  const section =
    plan.sections.find((s) => mid >= s.start && mid < s.end) ??
    plan.sections.find((s) => s.end > start && s.start < end)
  const hits = plan.hits
    .filter((h) => h.time >= start - 0.05 && h.time <= end + 0.05)
    .map((h) => ({
      offset: round1(Math.max(0, Math.min(seconds, h.time - start))),
      absolute: h.time,
      kind: h.kind,
    }))
  const lyrics =
    plan.timedLyrics
      ?.filter((l) => l.end > start + 0.1 && l.start < end - 0.1)
      .map((l) => l.text) ?? []
  return { section, hits, lyrics }
}

export function audioPromptContext(plan: AudioPlan, shotLength?: number) {
  const sections = plan.sections.map((s) => {
    const sectionHits = plan.hits.filter((h) => h.time >= s.start && h.time < s.end)
    const sectionLyrics = plan.timedLyrics
      ?.filter((l) => l.start >= s.start - 0.3 && l.start < s.end)
      .map((l) => `[${formatTimecode(l.start, true)}] ${l.text}`)
    return {
      段落: s.label,
      时间段: `${formatTimecode(s.start)}–${formatTimecode(s.end)}`,
      起止秒: [s.start, s.end],
      能量: s.energy === 'high' ? '高' : s.energy === 'medium' ? '中' : '低',
      强踩点秒: sectionHits.slice(0, 10).map((h) => ({
        秒: h.time,
        类型: h.kind === 'drop' ? '爆发重拍' : h.kind === 'downbeat' ? '小节重拍' : '重音',
      })),
      ...(sectionLyrics?.length ? { 歌词: sectionLyrics.slice(0, 12) } : {}),
    }
  })
  return {
    音频文件: plan.fileName,
    总时长秒: plan.duration,
    估算BPM: plan.bpm,
    每拍间隔秒: plan.beatInterval,
    节奏特征: plan.mood,
    ...(shotLength ? { 单镜秒数上限: shotLength } : {}),
    段落与踩点: sections,
    ...(plan.timedLyrics?.length
      ? { 时间轴歌词数: plan.timedLyrics.length }
      : plan.lyrics
        ? { 歌词文本: plan.lyrics.slice(0, 6000) }
        : {}),
  }
}
