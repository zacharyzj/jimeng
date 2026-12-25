import { api } from './api.ts'
import { directActing, splitSentences } from './actingDirector.ts'
import { castVoices, speechRequest, voiceVersion } from './dubbingVoice.ts'
import { readDataURL } from './importFiles.ts'
import { actDialogue, speechDirection, type DeliveryChoice } from './performance.ts'
import { measureVoice, stampVoice } from './shotTimeline.ts'
import { removeLipSync, type Dubbing } from './sound.ts'
import type { Project, Shot, Episode } from './types.ts'
import { paceLock, sequenceReadings, shotBounds, withPacing, type Reading } from './voicePacing.ts'
import { labelledDialogue, lineVoice, parseDialogue, speechSamples, type DialogueLine, type VoicedLine } from './voiceTurns.ts'
import { attributeLines } from './directorReview.ts'
import { continuousReadings, type Unit } from './continuousRecording.ts'

type Options = {
  lines: VoicedLine[]
  source?: string
  follow: boolean
  align: boolean
  continuous?: boolean
  delivery: DeliveryChoice
  signal: AbortSignal
  progress: (label: string) => void
}

function makeUnits(lines: VoicedLine[], cast: ReturnType<typeof castVoices>): Unit[] {
  const units = lines.flatMap((line, group) => {
    const profile = cast.get(line.voice)?.profile
    const preset = profile?.kind === 'preset' ? profile.voice : line.voice
    const directed = profile?.kind !== 'reference' && !preset.startsWith('kokoro:')
    const parts = directed ? splitSentences([line]) : [line]
    return parts.map((part) => ({ ...part, group, directed, profile }))
  })
  if (!units.length || units.length > 24 || units.some((u) => !u.text.trim() || u.text.length > 600))
    throw Error('每个镜头支持 1 至 24 句对白，每句最多 600 字。')
  return units
}

export async function performShot(p: Project, s: Shot, options: Options): Promise<Shot> {
  const units = makeUnits(options.lines, castVoices(p))
  const session =
    options.continuous && options.delivery === 'auto'
      ? continuousReadings(
          p,
          units.map((line) => ({ shot: s, line })),
          options.signal,
          options.align,
        )
      : undefined
  return recordShot(p, s, options, units, session)
}

async function recordShot(
  p: Project,
  s: Shot,
  options: Options,
  units: Unit[],
  session?: ReturnType<typeof continuousReadings>,
): Promise<Shot> {
  const { lines, source, follow, delivery, signal, progress } = options
  signal.throwIfAborted()
  if (s.pendingRun) throw Error('本镜视频正在等待找回，请先完成该任务。')
  const directed = units.filter((u) => u.directed && !session?.includes(u))
  const hints = Object.fromEntries(
    directed.map((u) => [u.name, u.profile?.kind === 'preset' ? (u.profile.acting ?? '') : '']),
  )
  if (directed.length && delivery === 'auto') progress('导演正在逐句安排表演…')
  const instructions =
    delivery === 'auto'
      ? await directActing(p, s, directed, signal, hints)
      : directed.map((u) => [hints[u.name], speechDirection(s, u, delivery)].filter(Boolean).join('。'))
  const readings: Reading[] = []
  let next = 0
  for (const unit of units) {
    signal.throwIfAborted()
    if (session?.includes(unit)) {
      readings.push(await session.read(unit, progress))
      continue
    }
    const { group, directed, profile, ...line } = unit
    const instruct = directed ? instructions[next++] : undefined
    progress('逐句配音 · ' + (readings.length + 1) + ' / ' + units.length)
    const request = await speechRequest(line.voice, profile, line.text, readDataURL, instruct)
    const samples = speechSamples(await api('sound', request, signal))
    readings.push({
      ...line,
      group,
      voiceVersion: voiceVersion(line.voice, profile),
      instruct,
      instructed: directed,
      samples,
    })
  }
  signal.throwIfAborted()
  const bounds = shotBounds(p, s, follow)
  const { audio, seconds, turns, performance } = sequenceReadings(
    readings,
    lines.map((l) => l.text),
    s.seconds,
    bounds,
  )
  const shot = bounds.locked ? s : withPacing(s, seconds)
  const first = turns[0]
  const dub: Dubbing = {
    text: lines.map((l) => l.text).join('\n'),
    audio,
    performance,
    narration: turns.every((t) => t.offscreen),
    instructed: units.some((u) => u.directed),
    ...(source === undefined
      ? {
          voice: first.voice,
          voiceVersion: first.voiceVersion,
          manualVoice: !first.voice.startsWith('cast:'),
        }
      : { voice: 'dialogue', dialogue: { source, turns } }),
  }
  progress('测量实际发声时间…')
  const take = await actDialogue(shot, dub, delivery, first.note, true)
  const dubbing = await measureVoice(shot, stampVoice(shot, take), signal, options.align)
  signal.throwIfAborted()
  return { ...shot, ...removeLipSync(shot), dubbing }
}

export function targetsForVoices(ep: Episode) {
  return ep.shots.flatMap((s, i) =>
    !s.dubbing && !paceLock(s) && !ep.subtitles?.shots[s.id] && parseDialogue(s.dialogue, s.characters).length
      ? [i]
      : [],
  )
}

export async function prepareEpisodeVoices(
  p: Project,
  ep: Episode,
  signal: AbortSignal,
  align: boolean,
  progress: Options['progress'],
  save: (shots: Shot[], index: number) => void,
  continuous = false,
  selected?: ReadonlyMap<number, DialogueLine[] | undefined>,
) {
  // A limited range can include a speaker assignment from auto-casting. Reuse
  // that decision rather than billing the director for a second attribution.
  const targets = selected
    ? ep.shots.flatMap((s, i) =>
        selected.has(i) && !s.dubbing && parseDialogue(s.dialogue, s.characters).length ? [i] : [],
      )
    : targetsForVoices(ep)
  const cast = castVoices(p)
  const shots = ep.shots.slice()
  async function plan(s: Shot,i:number) {
    const raw = parseDialogue(s.dialogue, s.characters, true)
    const attributed = selected?.get(i) ?? await attributeLines(p, s, raw, signal)
    const lines = attributed.map((l) => {
      const voice = lineVoice(l, cast, '')
      if (!voice && !l.offscreen) throw Error('请先在资产中绑定「' + l.name + '」的音色。')
      if (!voice && !l.name && !s.dialogue.includes('旁白')) throw Error('请先为画外音指定角色。')
      if (!voice && l.name && !/^(旁白|画外音|narrator)$/i.test(l.name))
        throw Error('请先在资产中绑定「' + l.name + '」的音色。')
      return { ...l, voice: voice || 'Vivian' }
    })
    const source = raw.some((l) => !l.name && !l.offscreen) ? labelledDialogue(lines) : s.dialogue
    return { lines, units: makeUnits(lines, cast), source }
  }
  const plans = new Map<number, Awaited<ReturnType<typeof plan>>>()
  let session: ReturnType<typeof continuousReadings> | undefined
  if (continuous) {
    for (const i of targets) {
      signal.throwIfAborted()
      progress('镜头 ' + (i + 1) + ' · 识别说话人并安排连续录制')
      try {
        plans.set(i, await plan(shots[i],i))
      } catch (e) {
        signal.throwIfAborted()
        throw Error(
          '镜头 ' + (i + 1) + ' · ' + (e instanceof Error ? e.message : String(e)) + ' 尚未开始录制。',
        )
      }
    }
    const entries = Array.from(plans).flatMap(([i, { units }]) =>
      units.map((line) => ({ shot: shots[i], line })),
    )
    session = continuousReadings(p, entries, signal, align)
  }
  for (const [done, i] of targets.entries()) {
    signal.throwIfAborted()
    const s = shots[i]
    const show = (what: string) =>
      progress('镜头 ' + (i + 1) + ' · ' + (done + 1) + ' / ' + targets.length + ' · ' + what)
    if (!continuous) show('识别说话人')
    try {
      const { lines, units, source } = plans.get(i) ?? (await plan(s,i))
      shots[i] = await recordShot(
        p,
        s,
        {
          lines,
          source,
          delivery: 'auto',
          signal,
          progress: show,
          follow: !ep.subtitles?.shots[s.id],
          align,
        },
        units,
        session,
      )
      signal.throwIfAborted()
    } catch (e) {
      signal.throwIfAborted()
      throw Error(
        '镜头 ' +
          (i + 1) +
          ' · ' +
          (e instanceof Error ? e.message : String(e)) +
          ' 已保存 ' +
          done +
          ' 镜。',
      )
    }
    // A queue pause raised by a committed checkpoint must reach its caller
    // intact rather than surfacing as a failed synthesis.
    await save(shots.slice(), i)
  }
  return targets.length
}
