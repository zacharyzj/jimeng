import { planAmbience } from './ambience.ts'
import { stampVoice } from './shotTimeline.ts'
import { voiceKey } from './characterVoice.ts'
import { wan14Model } from './media.ts'
import { makeProject, presets, ratios } from './project.ts'
import { parseImportedShots, parseResult } from './skills.ts'
import { voices, offscreen, type SubtitleEdit } from './sound.ts'
import type { Project } from './types.ts'

// MUXUCUT1 stores one local Wan edit. Each binary part follows the previous
// part, with no paths, URLs or compression. IDs and agent settings stay local.
const mb = 1024 * 1024
const invalid = '成片工程格式不正确或文件不完整。'
function check(ok: unknown): asserts ok {
  if (!ok) throw Error(invalid)
}
function row(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value as Record<string, unknown>
}
function str(value: unknown) {
  check(typeof value === 'string')
  return value
}
function number(value: unknown, min: number, max: number) {
  check(typeof value === 'number' && value >= min && value <= max)
  return value
}
function size(value: unknown, max: number) {
  check(Number.isSafeInteger(value))
  return number(value, 1, max)
}
function captions(input: unknown, seconds: number): SubtitleEdit | undefined {
  check(Array.isArray(input) && input.length <= 50)
  if (!input.length) return
  let end = 0
  const cues = input.map((item) => {
    const cue = row(item)
    const start = number(cue.start, end, seconds)
    end = number(cue.end, start, seconds)
    const text = str(cue.text)
    check(start < end && text.trim() && text.length <= 600)
    return { text, start, end }
  })
  return { text: cues.map((c) => c.text).join('\n'), start: cues[0].start, end, cues }
}

export async function readCut(file: Blob, defaults: Pick<Project, 'agents' | 'agentOptions'>) {
  if (file.size > 768 * mb) throw Error('成片工程超过 768 MB，请按集拆分后再导入。')
  const header = await file.slice(0, 12).arrayBuffer()
  const decoder = new TextDecoder()
  check(header.byteLength === 12 && decoder.decode(header.slice(0, 8)) === 'MUXUCUT1')
  let cursor = 12 + size(new DataView(header).getUint32(8, true), 2 * mb)
  check(cursor < file.size)
  let meta
  try {
    meta = row(JSON.parse(await file.slice(12, cursor).text()))
  } catch {
    throw Error(invalid)
  }

  async function part(length: unknown, type: 'audio/wav' | 'video/mp4' | 'image/png') {
    const count = size(length, (type === 'image/png' ? 12 : 128) * mb)
    check(count >= 12 && cursor + count <= file.size)
    // Copy from the chosen file so moving it afterwards won't break the project.
    const data = await file.slice(cursor, cursor + count).arrayBuffer()
    cursor += count
    const tag = (offset: number) => decoder.decode(data.slice(offset, offset + 4))
    if (type === 'video/mp4') check(tag(4) === 'ftyp')
    if (type === 'audio/wav') check(tag(0) === 'RIFF' && tag(8) === 'WAVE')
    if (type === 'image/png')
      check(new Uint8Array(data)[0] === 137 && tag(1) === 'PNG\r' && tag(4) === '\r\n\x1a\n')
    return new Blob([data], { type })
  }
  let images = 0
  async function png(length: unknown) {
    const image = await part(length, 'image/png')
    images += image.size
    check(images <= 96 * mb)
    const bytes = new Uint8Array(await image.arrayBuffer())
    let data = ''
    for (let i = 0; i < bytes.length; i += 24576)
      data += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)))
    return 'data:image/png;base64,' + data
  }

  const style = presets.find((s) => s.name === meta.style)
  const ratio = str(meta.ratio)
  check(style && ratios.includes(ratio))
  const clips = meta.shots
  const assets = meta.assets
  check(Array.isArray(clips) && clips.length <= 240 && Array.isArray(assets) && assets.length <= 500)
  const project = makeProject({
    title: str(meta.title) + ' · 成片',
    prompt: '',
    audience: str(meta.audience),
    agents: defaults.agents,
    style,
    ratio,
    references: [],
    episodes: [{ title: str(meta.episode), outline: str(meta.outline), body: str(meta.body), shots: [] }],
  })
  project.agentOptions = defaults.agentOptions
  // Only use the external IDs for navigation. Never use them as database keys.
  const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
  if (typeof meta.sourceId === 'string' && uuid.test(meta.sourceId)) project.sourceProjectId = meta.sourceId
  project.cutId = typeof meta.cutId === 'string' && uuid.test(meta.cutId) ? meta.cutId : crypto.randomUUID()
  project.mediaAgents = {
    image: { provider: 'comfyui', model: 'flux-2-klein-4b' },
    video: { provider: 'comfyui', model: wan14Model.id, resolution: '480p', lightx2v: true },
  }
  if (meta.completeAssets === true && assets.some((asset) => row(asset).image === undefined))
    throw Error('成片工程的资产图片不完整，请检查导出文件。')
  if (assets.length) {
    Object.assign(project, parseResult(project, 'analyze', 0, JSON.stringify({ assets })))
    for (const [i, asset] of project.assets.entries()) {
      const length = row(assets[i]).image
      if (length !== undefined) asset.image = await png(length)
    }
  }
  const ep = project.episodes[0]
  ep.shots = parseImportedShots(clips, project.shotLength)
  ep.shotSource = ep.body
  ep.subtitles = { enabled: true, shots: {} }
  const cast = new Map<string, string>()
  for (const [i, shot] of ep.shots.entries()) {
    const clip = row(clips[i])
    shot.firstFrame = await png(clip.frame)
    shot.video = await part(clip.raw, 'video/mp4')
    shot.videoSource = 'comfyui'
    shot.videoLightx2v = true
    shot.videoPrompt = str(clip.prompt)
    const seconds = number(clip.duration, 0.1, shot.seconds)
    shot.processed = {
      seconds,
      fps: size(meta.fps, 120),
      width: size(meta.width, 4096),
      height: size(meta.height, 4096),
      deflicker: true,
      interpolate: true,
      upscale: true,
      video: await part(clip.cut, 'video/mp4'),
    }
    if (clip.speech !== undefined) {
      const voice = str(clip.voice)
      const speaker = str(clip.speaker)
      check(Object.hasOwn(voices, voice))
      if (speaker) cast.set(voiceKey(speaker), voice)
      const bound =
        speaker &&
        project.assets.some((a) => a.kind === 'character' && voiceKey(a.name) === voiceKey(speaker))
      shot.dubbing = stampVoice(shot, {
        text: str(clip.line),
        voice: bound ? 'cast:' + voiceKey(speaker) : voice,
        voiceVersion: voice,
        narration: offscreen(shot.dialogue),
        audio: await part(clip.speech, 'audio/wav'),
      })
    }
    const { fingerprint, labels } = planAmbience(ep, i)
    shot.ambience = { fingerprint, labels, volume: 1, audio: await part(clip.fx, 'audio/wav') }
    const edit = captions(clip.cues, seconds)
    if (edit) ep.subtitles.shots[shot.id] = edit
  }
  project.characterVoices = Object.fromEntries(
    [...cast].map(([name, voice]) => [name, { kind: 'preset', voice }]),
  )
  if (meta.music !== undefined)
    ep.music = {
      audio: await part(meta.music, 'audio/wav'),
      volume: 1,
      prompt: str(meta.musicPrompt),
    }
  check(cursor === file.size)
  return project
}
