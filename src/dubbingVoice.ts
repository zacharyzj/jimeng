import { characterVoice, voiceKey, voiceLabel, type CharacterVoice } from './characterVoice.ts'
import { offscreen, voices } from './sound.ts'
import type { Project, Shot } from './types.ts'

type VoiceOption = { name: string; label: string; value: string; profile: CharacterVoice }
export function castVoices(p: Pick<Project, 'assets' | 'characterVoices'>) {
  const result = new Map<string, VoiceOption>()
  for (const a of p.assets) {
    if (a.kind !== 'character') continue
    const value = 'cast:' + voiceKey(a.name)
    const profile = characterVoice(p, a.name)
    if (profile && !result.has(value))
      result.set(value, { name: a.name, label: a.name + ' · ' + voiceLabel(profile), value, profile })
  }
  return result
}

export function initialVoice(shot: Shot, cast: Map<string, VoiceOption>) {
  const saved = shot.dubbing
  if (saved?.voice.startsWith('cast:') && cast.has(saved.voice)) return saved.voice
  if (saved?.manualVoice && Object.hasOwn(voices, saved.voice)) return saved.voice
  // An explicit speaker takes precedence over the person on screen. Never
  // assign the listener's recording to an unlabelled narration or a group.
  const labels = shot.dialogue
    .trim()
    .split(/\r?\n/)
    .map((l) => l.match(/^([^：:\n]{1,40})[：:]/)?.[1])
    .filter((s): s is string => !!s)
  const speakers = new Set(labels.map((s) => voiceKey(s.replace(/[（(【\[].*?[）)】\]]/g, '').trim())))
  const name =
    speakers.size === 1
      ? [...speakers][0]
      : !speakers.size && shot.characters.length === 1 && !offscreen(shot.dialogue) && !saved?.narration
        ? voiceKey(shot.characters[0])
        : ''
  const value = 'cast:' + name
  if (name && cast.has(value)) return value
  return saved && Object.hasOwn(voices, saved.voice) ? saved.voice : 'Vivian'
}
export function voiceVersion(voice: string, profile?: CharacterVoice) {
  if (profile?.kind === 'preset' && (profile.design || profile.acting?.trim()))
    return JSON.stringify([profile.voice, profile.design === true, profile.acting?.trim()])
  return profile?.kind === 'reference' ? 'ref:' + profile.id : (profile?.voice ?? voice)
}
export async function speechRequest(
  voice: string,
  profile: CharacterVoice | undefined,
  text: string,
  encode: (blob: Blob) => Promise<string>,
  instruct?: string,
) {
  if (profile?.kind === 'reference' && profile.authorized) {
    return {
      kind: 'speech',
      text,
      reference: await encode(profile.audio),
      referenceText: profile.text.trim(),
    }
  }
  const preset = profile?.kind === 'preset' ? profile.voice : voice
  if (!Object.hasOwn(voices, preset)) throw Error('此角色的音色已解绑，请重新选择。')
  const design = profile?.kind === 'preset' && profile.design
  if (design && (!profile.acting?.trim() || !instruct?.trim() || preset.startsWith('kokoro:')))
    throw Error('设计音色需要千问 1.7B 和角色声线设定。请检查角色音色。')
  return {
    kind: 'speech',
    text,
    voice: preset,
    ...(design ? { design: profile.acting!.trim() } : {}),
    ...(instruct?.trim() && !preset.startsWith('kokoro:') ? { instruct: instruct.trim().slice(0, 240) } : {}),
  }
}
