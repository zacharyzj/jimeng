// Work on the decoded export buffers only. Never move an utterance across a
// cut or change the source WAV, lip timing, ambient timeline or subtitle times.
export type ChannelData = Pick<AudioBuffer, 'length' | 'sampleRate' | 'numberOfChannels' | 'getChannelData'>
export function dialogueEdges(input: ChannelData, duration: number) {
  const end = Math.min(input.length, Math.round(duration * input.sampleRate))
  const count = Math.min(Math.floor(end / 2), Math.round(0.004 * input.sampleRate))
  for (let c = 0; c < input.numberOfChannels; c++) {
    const x = input.getChannelData(c)
    for (let j = 0; j < count; j++) {
      const k = 0.5 - 0.5 * Math.cos((Math.PI * j) / count)
      x[j] *= k
      x[end - 1 - j] *= k
    }
  }
}
// Match only the boundary discontinuity. Ongoing scene sounds already share
// a timeline, so moving whole clips for a crossfade would double impacts.
export function matchAmbience(
  input: ChannelData,
  volume: number,
  prior: number[] | undefined,
  duration: number,
) {
  const last: number[] = []
  const end = Math.min(input.length, Math.round(duration * input.sampleRate))
  const count = Math.min(Math.floor(end / 2), Math.round(0.008 * input.sampleRate))
  for (let c = 0; c < input.numberOfChannels; c++) {
    const x = input.getChannelData(c)
    const anchor = prior?.[Math.min(c, prior.length - 1)]
    if (volume > 0 && anchor !== undefined && count) {
      const offset = anchor / volume - x[0]
      if (Math.abs(offset * volume) > 0.001) {
        for (let j = 0; j < count; j++) {
          const k = 0.5 + 0.5 * Math.cos((Math.PI * j) / count)
          x[j] = Math.max(-1, Math.min(1, x[j] + offset * k))
        }
      }
    }
    last.push(input.length + 1 >= Math.round(duration * input.sampleRate) ? (x[end - 1] ?? 0) * volume : 0)
  }
  return last
}

type RoomTail = { level: number; samples: number[] }

// Six 20 ms blocks. Avoid treating a footstep, impact, fade or silence as
// a change of room level. Measure both channels before choosing a common gain.
function steadyEdge(channels: Float32Array[], start: number, block: number) {
  let min = Infinity,
    max = 0,
    peak = 0,
    sum = 0
  for (let j = 0; j < 6; j++) {
    let power = 0
    for (const x of channels) {
      for (let i = start + block * j; i < start + block * (j + 1); i++) {
        power += x[i] * x[i]
        peak = Math.max(peak, Math.abs(x[i]))
      }
    }
    min = Math.min(min, power)
    max = Math.max(max, power)
    sum += power
  }
  const rms = Math.sqrt(sum / (6 * block * channels.length))
  if (rms > 0.0005 && max < 3 * min && peak < 5 * rms) return { rms, peak }
}

export function smoothAmbience(
  input: ChannelData,
  volume: number,
  prior: RoomTail | undefined,
  plan: { seconds: number; events: readonly { time: number }[] },
): RoomTail | undefined {
  const block = Math.round(input.sampleRate * 0.02)
  const count = 6 * block
  const end = Math.round(plan.seconds * input.sampleRate)
  if (volume <= 0 || end < 2 * count || Math.abs(input.length - end) > 1) return
  const channels = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i))
  const head = prior && !plan.events.some((e) => e.time <= 0.13) && steadyEdge(channels, 0, block)
  let anchor: number[] | undefined
  if (prior && head) {
    const level = head.rms * volume
    const ratio = prior.level / level
    // Only bridge a sustained step of about 3 dB or more. Respect the
    // requested level beyond the first 120 ms and limit correction to ±3.5 dB.
    const step = ratio < 0.7 || ratio > 1.42
    if (step) {
      const gain = Math.min(1.5, Math.max(2 / 3, ratio), Math.max(1, 0.96 / head.peak))
      for (let j = 0; j < count; j++) {
        const scale = 1 + (gain - 1) * (0.5 + 0.5 * Math.cos((Math.PI * j) / count))
        for (const x of channels) x[j] *= scale
      }
    }
    // A phase discontinuity can click even when RMS levels agree. Leave
    // ordinary adjacent samples alone and avoid importing loud peaks.
    const jump = channels.some(
      (x, i) => Math.abs(x[0] * volume - prior.samples[i]) > 3.5 * Math.max(level, prior.level),
    )
    if ((step || jump) && prior.samples.every((v) => Math.abs(v) <= 3 * level)) anchor = prior.samples
  }
  const samples = matchAmbience(input, volume, anchor, plan.seconds)
  // A planned sound can ring into the tail even if its attack was much earlier.
  if (plan.events.some((e) => e.time >= plan.seconds - 1.5)) return
  const tail = steadyEdge(channels, input.length - count, block)
  if (tail) return { level: tail.rms * volume, samples }
}

// Gradual, bounded level changes for consecutive takes of the same voice.
// A stage direction change (e.g. whisper to shout) resets the reference.
export function vocalLevel(b: ChannelData, previous?: number) {
  let peak = 0,
    total = 0,
    n = 0
  const len = Math.max(1, Math.round(b.sampleRate * 0.02))
  for (let j = 0; j < b.length; j += len) {
    let power = 0
    const end = Math.min(j + len, b.length)
    for (let c = 0; c < b.numberOfChannels; c++) {
      const x = b.getChannelData(c)
      for (let i = j; i < end; i++) {
        peak = Math.max(peak, Math.abs(x[i]))
        power += x[i] * x[i]
      }
    }
    power /= (end - j) * b.numberOfChannels
    if (power > 1e-4) {
      total += power
      n++
    }
  }
  const level = n ? Math.sqrt(total / n) : 0
  if (!level || !previous) return { gain: 1, level }
  const target = Math.sqrt(previous / level)
  const gain = Math.min(Math.max(1, 0.94 / peak), Math.max(0.75, Math.min(1.32, target)))
  return { gain, level: level * gain }
}
