import { api } from './api.ts'
import { voiceKey, type CharacterVoice } from './characterVoice.ts'
import { directContinuous } from './continuousDirector.ts'
import { speechRequest, voiceVersion } from './dubbingVoice.ts'
import { readDataURL } from './importFiles.ts'
import { timedWords, wordKey, type TimedWord } from './shotTimeline.ts'
import { splitRecording } from './splitRecording.ts'
import type { Project, Shot } from './types.ts'
import type { Reading } from './voicePacing.ts'
import { speechSamples, wav, type VoicedLine } from './voiceTurns.ts'

export type Unit = VoicedLine & {
  group: number
  directed: boolean
  profile?: CharacterVoice
}

type Entry = { shot: Shot; line: Unit }
type Show = (label: string) => void

// The local engine breaks long input into independent calls above 120 chars.
// Count the separators too. Keep the original words and punctuation for editing.
function script(items: Entry[]) {
  return items
    .map(({ line: { text } }, i) =>
      i === items.length - 1 || /[。！？.!?…][”’」』"]?$/u.test(text)
        ? text
        : text.replace(/[，,、；;：:]+$/u, '') + (/\p{Script=Han}/u.test(text) ? '。' : '.'),
    )
    .join('\n')
}

function groups(entries: Entry[]) {
  const latest = new Map<string, Entry[]>()
  const plans: Entry[][] = []
  for (const item of entries) {
    const u = item.line
    const role = voiceKey(u.name)
    if (!role || !u.directed || !wordKey(u.text)) continue
    // Voice alone cannot identify a performer: two characters may share a preset.
    if (u.voice.startsWith('cast:') && u.voice !== 'cast:' + role) continue
    const key = JSON.stringify([role, u.voice, voiceVersion(u.voice, u.profile)])
    const prior = latest.get(key)
    if (prior && prior.length < 8 && script([...prior, item]).length <= 116) prior.push(item)
    else {
      const next = [item]
      plans.push(next)
      latest.set(key, next)
    }
  }
  return plans.filter((group) => group.length > 1)
}

async function alignTake(samples: Int16Array, text: string, signal: AbortSignal) {
  try {
    const { words } = await api<{ words: TimedWord[] }>(
      'sound',
      {
        kind: 'align',
        audio: await readDataURL(wav(samples)),
        text,
        language: /\p{Script=Han}/u.test(text) ? 'Chinese' : 'English',
      },
      signal,
    )
    return timedWords(words, { text, start: 0, end: samples.length / 24000 })
  } catch {
    signal.throwIfAborted()
    return undefined
  }
}

// Lazily record each actor when the first matching shot is visited. Completed
// shots can be saved immediately. Only unsaved slices stay in this in-memory map.
export function continuousReadings(p: Project, entries: Entry[], signal: AbortSignal, align: boolean) {
  const planned = new Map<Unit, Entry[]>()
  const ready = new Map<Unit, Reading>()
  for (const items of groups(entries)) for (const { line } of items) planned.set(line, items)

  async function record(items: Entry[], show: Show, retry = false, singleHint?: string) {
    signal.throwIfAborted()
    const first = items[0].line
    const label = first.name + ' · ' + items.length + ' 句'
    show('导演安排连续表演 · ' + label)
    const plan = singleHint
      ? { instruct: singleHint, lines: [singleHint] }
      : await directContinuous(
          p,
          items,
          signal,
          first.profile?.kind === 'preset' ? (first.profile.acting ?? '') : '',
        )
    signal.throwIfAborted()
    const text = script(items)
    const req = await speechRequest(first.voice, first.profile, text, readDataURL, plan.instruct)
    if (!('instruct' in req) || !req.instruct) throw Error('此音色不支持连续表演，请使用千问 1.7B 音色。')
    const instruct = req.instruct
    show((retry ? '缩小分组重录 · ' : '同角色连续录制 · ') + label)
    const samples = speechSamples(await api<string>('sound', req, signal))
    signal.throwIfAborted()
    show('按台词切分录音 · ' + label)
    const words = align && items.length > 1 ? await alignTake(samples, text, signal) : undefined
    signal.throwIfAborted()
    let parts
    try {
      parts =
        items.length === 1
          ? [{ samples, start: 0, end: samples.length / 24000 }]
          : splitRecording(
              samples,
              items.map((i) => i.line.text),
              words,
            )
    } catch (error) {
      // Only a failed cut can trigger a bounded retry. Do not resubmit network,
      // model, director or cancellation failures. Never cut through speech.
      signal.throwIfAborted()
      if (items.length === 1) throw error
      show('句间停顿不清，分组重录 · ' + label)
      const mid = Math.ceil(items.length / 2)
      await record(items.slice(0, mid), show, true, mid === 1 ? plan.lines[0] : undefined)
      await record(items.slice(mid), show, true, items.length - mid === 1 ? plan.lines[mid] : undefined)
      return
    }
    const id = crypto.randomUUID()
    items.forEach(({ line }, i) => {
      const { profile, directed, ...rest } = line
      const { samples, start, end } = parts[i]
      ready.set(line, {
        ...rest,
        voiceVersion: voiceVersion(line.voice, profile),
        instructed: directed,
        instruct: plan.lines[i],
        samples,
        recording: {
          id,
          instruct,
          index: i + 1,
          count: items.length,
          start,
          end,
          method: items.length === 1 ? 'single' : words ? 'words' : 'pause',
          ...(retry && { retry }),
        },
      })
    })
  }
  return {
    includes: (line: Unit) => planned.has(line),
    async read(line: Unit, show: Show) {
      const items = planned.get(line)
      if (!items) throw Error('缺少连续录制计划。')
      if (!ready.has(line)) await record(items, show)
      const result = ready.get(line)!
      ready.delete(line)
      return result
    },
  }
}
