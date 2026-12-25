import { useState } from 'react'
import { type castVoices, voiceVersion } from './dubbingVoice.ts'
import type { SoundStatus } from './sound.ts'
import type { Shot } from './types.ts'
import { voiceCatalog } from './voiceCatalog.ts'
import { lineVoice, parseDialogue } from './voiceTurns.ts'
import { scriptChanged } from './shotTimeline.ts'

type Cast = ReturnType<typeof castVoices>
const fallback = ['Serena', 'Aiden', 'Vivian', 'Ryan', 'Dylan', 'Ono_Anna']

export function useDialogue(shot: Shot, cast: Cast) {
  const saved = scriptChanged(shot) ? undefined : shot.dubbing?.dialogue
  const [source, setSource] = useState(saved?.source ?? shot.dialogue)
  const lines = parseDialogue(source, shot.characters, true)
  const [chosen, setChosen] = useState(() => new Map(saved?.turns.map((t) => [t.name, t.voice])))
  const onscreen = [...new Set(lines.filter((l) => !l.offscreen && l.name).map((l) => l.name))]
  const speakers = [...new Set(lines.map((l) => l.name))].map((name, i) => {
    const line = lines.find((l) => l.name === name)!
    const voice = chosen.get(name) ?? lineVoice(line, cast, fallback[i % fallback.length])
    const offscreen = !onscreen.includes(name)
    return { name, voice, offscreen }
  })
  const voiced = lines.map((line) => ({ ...line, voice: speakers.find((s) => s.name === line.name)!.voice }))
  const stale =
    !saved ||
    saved.source !== source ||
    saved.turns.length !== lines.length ||
    voiced.some(({ name, voice, text, offscreen }, i) => {
      const t = saved.turns[i]
      return (
        t.name !== name ||
        t.text !== text ||
        t.offscreen !== offscreen ||
        t.voice !== voice ||
        t.voiceVersion !== voiceVersion(voice, cast.get(voice)?.profile)
      )
    })
  const turns = stale ? [] : saved.turns
  const sourceError = !lines.length
    ? '请输入需要朗读的对白。'
    : lines.length > 24
      ? '每个镜头最多 24 段对白。'
      : ''
  const unlabelled = lines.some((l) => !l.name && !l.offscreen)
  function labelTurns(labelled: typeof lines) {
    const names = [...new Set(labelled.map((l) => l.name))]
    return labelled.map((l) => ({
      ...l,
      voice: chosen.get(l.name) ?? lineVoice(l, cast, fallback[names.indexOf(l.name) % fallback.length]),
    }))
  }
  const syncError = !onscreen.length ? '旁白与画外音只混入声音，不同步口型。' : ''
  return {
    source,
    setSource,
    speakers,
    voiced,
    turns,
    stale,
    onscreen,
    sourceError,
    syncError,
    unlabelled,
    labelTurns,
    adopt: (dialogue: NonNullable<NonNullable<Shot['dubbing']>['dialogue']>) => {
      setSource(dialogue.source)
      setChosen(new Map(dialogue.turns.map((t) => [t.name, t.voice])))
    },
    changeVoice: (name: string, voice: string) => setChosen(new Map(chosen).set(name, voice)),
  }
}

type Dialogue = ReturnType<typeof useDialogue>
export function voiceIssue(dialogue: Dialogue, cast: Cast, status?: SoundStatus, instructed = false) {
  if (!status) return '正在检查本地配音组件…'
  for (const { voice, name } of dialogue.speakers) {
    const profile = cast.get(voice)?.profile
    const preset = profile?.kind === 'preset' ? profile.voice : voice
    const engine =
      profile?.kind === 'preset' && profile.design
        ? status.design
        : profile?.kind === 'reference'
          ? status.clone
          : preset.startsWith('kokoro:')
            ? status.kokoro
            : instructed
              ? status.instructed
              : status.speech
    if (voice.startsWith('cast:') && !profile) return name + '的角色音色已解绑，请重新选择。'
    if (!engine?.ready) return (name || '旁白') + ' · ' + (engine?.detail || '配音组件未安装。')
  }
  return ''
}

export function DialogueEditor({ dialogue: d, cast }: { dialogue: Dialogue; cast: Cast }) {
  return (
    <>
      <small>
        每行写「角色名：台词」。用「旁白」或「角色名（画外音）」标记画外声音。先使用已绑定的角色音色，其余音色可在这里改选。
      </small>
      <textarea
        aria-label="分段对白"
        rows={4}
        maxLength={6000}
        value={d.source}
        onChange={(e) => d.setSource(e.target.value)}
        placeholder={'林夏：还记得这条街吗？\n陈屿：嗯，七年了。'}
      />
      {d.sourceError && <small className="warn">{d.sourceError}</small>}
      {d.unlabelled && <small>未署名台词在配音时交给导演自动归属，无法判断时按画外音处理。</small>}
      {d.speakers.slice(0, 24).map(({ name, voice, offscreen }) => (
        <div className="snd-speaker" key={name}>
          <strong>
            {name || '未署名'}
            {offscreen && <small> · 画外</small>}
          </strong>
          <select
            aria-label={(name || '未署名') + '的音色'}
            value={voice}
            onChange={(e) => d.changeVoice(name, e.target.value)}
          >
            {voice.startsWith('cast:') && !cast.has(voice) && <option value={voice}>已解绑，请重选</option>}
            {cast.size > 0 && (
              <optgroup label="跟随角色">
                {[...cast.values()].map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            )}
            {['千问', 'Kokoro'].map((group) => (
              <optgroup key={group} label={group + ' · 仅本镜使用'}>
                {voiceCatalog
                  .filter((v) => v.source === group)
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </div>
      ))}
      {d.voiced.length > 0 && d.voiced.length <= 24 && (
        <div className="snd-lines" aria-label="对白时间轴">
          {d.voiced.map((line, i) => {
            const t = d.turns[i]
            return (
              <div key={i}>
                <small>
                  {t ? t.start.toFixed(2) + ' – ' + t.end.toFixed(2) + ' 秒' : '第 ' + (i + 1) + ' 句'}
                </small>
                <span>
                  <b>
                    {line.name || '未署名'}
                    {line.offscreen ? ' · 画外' : ''}
                  </b>
                  　{line.text}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
