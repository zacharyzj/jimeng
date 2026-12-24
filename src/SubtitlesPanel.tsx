import { useMemo, useState } from 'react'
import { download } from './project.ts'
import type { SubtitleEdit, Subtitles } from './sound.ts'
import { episodeSrt, subtitleFor } from './subtitles.ts'
import type { Episode, Shot } from './types.ts'

type Props = {
  disabled: boolean
  episode: Episode
  shot: Shot
  save: (settings: Subtitles) => void
}

export function SubtitlesPanel({ episode, shot, disabled, save }: Props) {
  const settings = episode.subtitles || { enabled: false, shots: {} }
  const edit = settings.shots[shot.id]
  const cue = subtitleFor(shot, settings)
  const [draft, setDraft] = useState<{ start: string; end: string }>()
  const times = draft || { start: String(cue.start), end: String(cue.end) }
  const valid = ({ start, end }: typeof times) =>
    start !== '' && +start >= 0 && +start < +end && +end <= cue.duration
  const srt = useMemo(() => episodeSrt(episode), [episode])

  function update(patch?: SubtitleEdit) {
    const shots = { ...settings.shots }
    if (patch) shots[shot.id] = { ...edit, cues: undefined, ...patch }
    else {
      delete shots[shot.id]
      setDraft(undefined)
    }
    save({ ...settings, shots })
  }
  return (
    <fieldset disabled={disabled}>
      <legend>中英文字幕</legend>
      <div className="snd-row">
        <label>
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => {
              setDraft(undefined)
              save({ ...settings, enabled: e.target.checked })
            }}
          />
          本集显示并导出字幕
        </label>
        <button
          className="pr-btn"
          disabled={!srt || !valid(times)}
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob(['\uFEFF', srt], { type: 'application/x-subrip;charset=utf-8' }),
            )
            download(url, (episode.title || '本集') + '.srt')
            setTimeout(() => URL.revokeObjectURL(url), 60_000)
          }}
        >
          下载本集 SRT
        </button>
      </div>
      <small>
        优先使用配音台词，其次使用分镜对白。可输入中文或英文，英文按单词换行。开启后字幕会写入导出画面。
      </small>
      {settings.enabled && (
        <>
          <textarea
            aria-label="本镜字幕"
            placeholder="本镜无对白，可手动添加字幕。留空可隐藏本镜字幕。"
            rows={2}
            maxLength={600}
            value={cue.text}
            onChange={(e) => update({ text: e.target.value })}
          />
          <div className="snd-row">
            {(['start', 'end'] as const).map((key) => (
              <label key={key}>
                {key === 'start' ? '开始' : '结束'}（秒）
                <input
                  aria-label={key === 'start' ? '字幕开始时间' : '字幕结束时间'}
                  type="number"
                  min={0}
                  max={cue.duration}
                  step="0.01"
                  value={times[key]}
                  onChange={(e) => {
                    const next = { ...times, [key]: e.target.value }
                    setDraft(next)
                    if (valid(next)) update({ start: +next.start, end: +next.end })
                  }}
                />
              </label>
            ))}
            <button className="pr-btn" disabled={!edit && !draft} onClick={() => update()}>
              恢复自动字幕
            </button>
          </div>
          {valid(times) ? (
            <small>
              本镜 · {cue.source} · {+cue.duration.toFixed(3)} 秒。时间从本镜开头算起，留空可隐藏本镜字幕。
            </small>
          ) : (
            <small className="warn">
              请设置有效的起止时间，结束时间不能超过 {+cue.duration.toFixed(3)} 秒。已保留上次有效时间。
            </small>
          )}
        </>
      )}
    </fieldset>
  )
}
