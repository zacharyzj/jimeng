import { voices } from './sound.ts'
import type { Project } from './types.ts'

export type ReferenceVoice = {
  kind: 'reference'
  id: string
  audio: Blob
  text: string
  authorized: true
  label?: string
  language?: string
  gender?: string
}
export const voiceActingLimit = 80
export type CharacterVoice =
  { kind: 'preset'; voice: keyof typeof voices; acting?: string; design?: boolean } | ReferenceVoice

// Keep recordings separate from assets. Image and text requests use the asset list.
// Different outfits have their own asset IDs but share the character's name.
export function voiceKey(name: string) {
  return name
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '')
    .toLowerCase()
}

type Cast = Pick<Project, 'characterVoices'>

export function characterVoice(project: Cast, name: string): CharacterVoice | undefined {
  const key = voiceKey(name)
  const map = project.characterVoices
  if (!key || !map || !Object.hasOwn(map, key)) return
  const v = map[key]
  if (v?.kind === 'preset' && Object.hasOwn(voices, v.voice)) return v
  if (
    v?.kind === 'reference' &&
    v.authorized === true &&
    v.audio instanceof Blob &&
    v.audio.size &&
    v.id &&
    typeof v.text === 'string'
  )
    return v
}

export function voiceLabel(v?: CharacterVoice) {
  if (!v) return '未绑定'
  if (v.kind === 'reference') return v.label || '本机参考音'
  return v.design ? '千问 VoiceDesign' : voices[v.voice]
}

export type LibraryVoice = {
  id: string
  label: string
  source: string
  language: string
  gender: string
  preview?: string
  reference?: ReferenceVoice
}

export function uploadedVoices(project: Cast): LibraryVoice[] {
  const options: LibraryVoice[] = []
  for (const name of Object.keys(project.characterVoices ?? {})) {
    const voice = characterVoice(project, name)
    if (voice?.kind === 'reference')
      options.push({
        id: 'upload:' + voice.id,
        source: '本机上传',
        label: name + ' · ' + voiceLabel(voice),
        gender: voice.gender ?? '',
        language: voice.language ?? '',
        reference: voice,
      })
  }
  return options
}

export function matchingVoices(
  voices: LibraryVoice[],
  filters: { term: string; language: string; gender: string; source: string },
) {
  const term = voiceKey(filters.term)
  return voices.filter(
    (v) =>
      (!filters.language || v.language === filters.language) &&
      (!filters.gender || v.gender === filters.gender) &&
      (!filters.source || v.source === filters.source) &&
      (!term || voiceKey(v.label + ' ' + (v.reference ? '' : v.id)).includes(term)),
  )
}

export function voiceChange(project: Cast, name: string, voice?: CharacterVoice): Cast {
  const key = voiceKey(name)
  if (!key) throw Error('请选择角色。')
  const copy = { ...project.characterVoices }
  if (voice?.kind === 'preset') {
    const qwen = !voice.voice.startsWith('kokoro:')
    const acting = qwen && voice.acting?.trim().slice(0, voiceActingLimit).trimEnd()
    if (qwen && voice.design && !acting) throw Error('请填写声线设定后再使用 VoiceDesign。')
    voice = {
      kind: 'preset',
      voice: voice.voice,
      ...(acting ? { acting } : {}),
      ...(acting && voice.design ? { design: true } : {}),
    }
  }
  if (voice) return { characterVoices: { ...copy, [key]: voice } }
  delete copy[key]
  return { characterVoices: Object.keys(copy).length ? copy : undefined }
}

const sampleRate = 24000
export function referenceWav(
  buffer: Pick<AudioBuffer, 'length' | 'sampleRate' | 'numberOfChannels' | 'getChannelData'>,
) {
  const size = buffer.length
  if (buffer.sampleRate !== sampleRate || !buffer.numberOfChannels)
    throw Error('音频格式不支持，请尝试 WAV 文件。')
  if (size < 3 * sampleRate || size > 20 * sampleRate) throw Error('请选取 3 至 20 秒的单人录音。')
  return monoPcmWav(buffer)
}

export function monoPcmWav(
  buffer: Pick<AudioBuffer, 'length' | 'sampleRate' | 'numberOfChannels' | 'getChannelData'>,
) {
  const { length: size, sampleRate } = buffer
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
  // Re-encode a fresh PCM file so tags and the original file name stay out of the project.
  const data = new ArrayBuffer(44 + size * 2)
  const view = new DataView(data)
  const tag = (at: number, s: string) => new Uint8Array(data, at, s.length).set(new TextEncoder().encode(s))
  tag(0, 'RIFF')
  view.setUint32(4, data.byteLength - 8, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, size * 2, true)
  let peak = 0
  for (let i = 0; i < size; i++) {
    let sample = 0
    for (const channel of channels) sample += channel[i]
    const scaled = Math.max(-1, Math.min(1, sample / channels.length))
    peak = Math.max(peak, Math.abs(scaled))
    view.setInt16(44 + i * 2, Math.round(scaled * 32767), true)
  }
  if (!(peak > 0.001)) throw Error('参考音频过轻或无声，请换一段清晰的录音。')
  return new Blob([data], { type: 'audio/wav' })
}

export async function readReferenceVoice(file: File) {
  if (!file.size || file.size > 25 * 1024 * 1024) throw Error('请选择 25 MB 以内的音频文件。')
  const context = new OfflineAudioContext(1, 1, sampleRate)
  const buffer = await context.decodeAudioData(await file.arrayBuffer()).catch(() => {
    throw Error('无法读取这段录音，请尝试 WAV 或 MP3 文件。')
  })
  return referenceWav(buffer)
}
