import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Mic, Music, AudioLines } from 'lucide-react'
import { api, message } from './api.ts'
import type { Episode, Shot } from './types.ts'
import { readDataURL } from './importFiles.ts'
import { useMediaUrl, Modal, RenderTime } from './ui.tsx'
import { voices, type SoundTool, type SoundStatus } from './sound.ts'
import { musicTimeout, speechTimeout, syncTimeout } from './timeouts.ts'
import './sound.css'

type Props = { episode: Episode; shot: Shot; commit: (patch: Partial<Episode>) => void; close: () => void }
const names = { speech: 'Qwen3-TTS', sync: 'MuseTalk', music: 'ACE-Step' }
const limits = { speech: speechTimeout, sync: syncTimeout, music: musicTimeout }
const tasks = { speech: '生成配音', sync: '同步口型', music: '生成音乐' }
const controls = { speech: Mic, sync: AudioLines, music: Music }
export function SoundPanel({ episode, shot, commit, close }: Props) {
  const [status, setStatus] = useState<SoundStatus>()
  const [text, setText] = useState(
    shot.dubbing?.text ?? shot.dialogue.replace(/^[^：:\n]{1,10}[：:]\s*/gm, ''),
  )
  const [voice, setVoice] = useState(shot.dubbing?.voice || 'Vivian')
  const [narration, narrate] = useState(shot.dubbing?.narration || false)
  const [prompt, describe] = useState(
    episode.music?.prompt || '舒缓的电影配乐，钢琴与弦乐，克制、温暖，纯音乐，无人声',
  )
  const duration = episode.shots.reduce((s, item) => s + item.seconds, 0)
  const [seconds, durationChange] = useState(Math.max(10, Math.min(120, duration)))
  const [volume, changeVolume] = useState(episode.music?.volume ?? 0.2)
  const [error, fail] = useState('')
  const [notice, note] = useState('')
  const [job, setJob] = useState<{ kind: SoundTool; since: number }>()
  const busy = job?.kind
  const [refresh, scan] = useState(0)
  const abort = useRef<AbortController>(null)
  const speech = useMediaUrl(shot.dubbing?.audio)
  const bgm = useMediaUrl(episode.music?.audio)
  const sync = useMediaUrl(shot.synced)
  const source = useMediaUrl(shot.video)
  const stale =
    !!shot.dubbing &&
    (shot.dubbing.text !== text.trim() ||
      shot.dubbing.voice !== voice ||
      shot.dubbing.narration !== narration)
  const [length, measure] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    setStatus(undefined)
    api<SoundStatus>('sound-status', {}, c.signal)
      .then(setStatus)
      .catch((e) => {
        if (!c.signal.aborted) fail(message(e))
      })
    return () => c.abort()
  }, [refresh])
  useEffect(() => () => abort.current?.abort(), [])
  const save = (patch: Partial<Shot>) =>
    commit({ shots: episode.shots.map((s) => (s.id === shot.id ? { ...s, ...patch } : s)) })
  async function make(kind: SoundTool) {
    if (abort.current) return
    const c = new AbortController()
    abort.current = c
    fail('')
    note('')
    setJob({ kind, since: Date.now() })
    try {
      let data: Record<string, unknown>
      if (kind === 'speech') data = { kind, text: text.trim(), voice }
      else if (kind === 'music') data = { kind, prompt, seconds }
      else {
        if (!shot.dubbing || !shot.video || stale || narration) throw Error('请确认本镜头的视频和对白配音。')
        // MediaRecorder can append a comma-separated codecs parameter. Send
        // the plain container MIME type used by the local media endpoint.
        const video = shot.video.slice(0, shot.video.size, shot.video.type.split(';')[0])
        data = { kind, video: await readDataURL(video), audio: await readDataURL(shot.dubbing.audio) }
      }
      const url = await api<string>('sound', data, c.signal)
      if (!url.startsWith(kind === 'sync' ? 'data:video/mp4;base64,' : 'data:audio/wav;base64,'))
        throw Error('未收到有效的媒体文件。')
      const blob = await (await fetch(url, { signal: c.signal })).blob()
      c.signal.throwIfAborted()
      if (kind === 'speech')
        save({ dubbing: { text: text.trim(), voice, narration, audio: blob }, synced: undefined })
      else if (kind === 'music') commit({ music: { audio: blob, volume, prompt } })
      else save({ synced: blob })
      note(names[kind] + ' 已完成，将用于连播和导出。')
    } catch (e) {
      fail(c.signal.aborted ? '已取消本机任务。' : message(e))
    } finally {
      abort.current = null
      setJob(undefined)
    }
  }
  function action(kind: SoundTool, disabled: boolean) {
    const Icon = controls[kind]
    return (
      <div className="snd-action">
        <button
          type="button"
          className="pr-btn"
          disabled={!!busy || !status?.[kind]?.ready || disabled}
          onClick={() => void make(kind)}
        >
          {kind === busy ? <LoaderCircle className="spin" /> : <Icon />}
          {busy === kind ? '本机处理中…' : tasks[kind]}
        </button>
        {job?.kind === kind ? (
          <RenderTime since={job.since} service={names[kind]} minutes={limits[kind]} queued />
        ) : (
          <small>{status?.[kind]?.detail || '正在检查本地组件…'}</small>
        )}
      </div>
    )
  }
  return (
    <Modal
      title="配音与配乐"
      wide
      close={() => {
        abort.current?.abort()
        close()
      }}
    >
      <div className="snd">
        <div className="snd-info">
          <span>
            本机生成 · 镜头 {episode.shots.indexOf(shot) + 1} · {shot.seconds} 秒
          </span>
          <button className="pr-btn" disabled={!!busy} onClick={() => scan((x) => x + 1)}>
            刷新组件
          </button>
        </div>
        <fieldset disabled={!!busy}>
          <legend>镜头配音</legend>
          <div className="snd-row">
            <select
              aria-label="配音类型"
              value={narration ? 'narration' : 'dialogue'}
              onChange={(e) => narrate(e.target.value === 'narration')}
            >
              <option value="dialogue">角色对白</option>
              <option value="narration">旁白</option>
            </select>
            <select aria-label="配音音色" value={voice} onChange={(e) => setVoice(e.target.value)}>
              {Object.entries(voices).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <textarea
            aria-label="配音文本"
            rows={2}
            maxLength={600}
            value={text}
            placeholder="输入需要朗读的台词或旁白"
            onChange={(e) => setText(e.target.value)}
          />
          {action('speech', !text.trim())}
          {speech && (
            <>
              <div className="snd-row">
                <audio
                  key={speech}
                  controls
                  src={speech}
                  onLoadedMetadata={(e) => measure(e.currentTarget.duration)}
                />
                <a className="pr-btn" href={speech} download="镜头配音.wav">
                  下载配音
                </a>
                <button
                  className="pr-btn"
                  onClick={() => {
                    save({ dubbing: undefined, synced: undefined })
                    measure(0)
                  }}
                >
                  移除配音
                </button>
              </div>
              {length > shot.seconds + 0.1 && (
                <small className="warn">
                  录音长于镜头，预览和导出将在镜头结束时截断。请精简配音文本后重新生成。
                </small>
              )}
              {stale && <small>文字或音色已修改，请重新生成配音以应用变化。</small>}
              <small>有配音的镜头会静音原声。重新生成或移除配音会清除旧的口型结果。</small>
            </>
          )}
        </fieldset>
        <fieldset disabled={!!busy}>
          <legend>对白口型</legend>
          <small>使用原镜头视频和当前对白配音，适合清晰、单人正脸镜头。旁白无需同步。</small>
          {action('sync', !source || !speech || narration || stale || length > shot.seconds + 0.1)}
          {sync && (
            <div className="snd-row">
              <a className="pr-btn" href={sync} download="同步口型.mp4">
                下载口型视频
              </a>
              <button className="pr-btn" onClick={() => save({ synced: undefined })}>
                恢复原镜头
              </button>
            </div>
          )}
        </fieldset>
        <fieldset disabled={!!busy}>
          <legend>本集背景音乐</legend>
          <textarea
            aria-label="配乐描述"
            maxLength={500}
            rows={2}
            value={prompt}
            onChange={(e) => describe(e.target.value)}
          />
          <div className="snd-row">
            <label>
              秒数{' '}
              <input
                aria-label="配乐秒数"
                type="number"
                min="10"
                max="120"
                value={seconds}
                onChange={(e) => durationChange(+e.target.value)}
              />
            </label>
            <label>
              混音音量 {Math.round(volume * 100)}%{' '}
              <input
                aria-label="背景音乐音量"
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={volume}
                onChange={(e) => {
                  const v = +e.target.value
                  changeVolume(v)
                  if (episode.music) commit({ music: { ...episode.music, volume: v } })
                }}
              />
            </label>
          </div>
          <small>本集约 {duration} 秒。音乐不足时循环播放，超出时随画面结束。</small>
          {action('music', !prompt.trim() || !Number.isInteger(seconds) || seconds < 10 || seconds > 120)}
          {bgm && (
            <div className="snd-row">
              <audio
                controls
                src={bgm}
                ref={(node) => {
                  if (node) node.volume = volume
                }}
              />
              <a className="pr-btn" href={bgm} download="本集配乐.wav">
                下载音乐
              </a>
              <button className="pr-btn" onClick={() => commit({ music: undefined })}>
                移除音乐
              </button>
            </div>
          )}
        </fieldset>
        {busy && (
          <button className="pr-btn" onClick={() => abort.current?.abort()}>
            停止生成
          </button>
        )}
        <div role="status" className={error ? 'warn' : ''}>
          {error || notice || '生成结果自动保存在项目中。处理时关闭窗口将取消本次任务。'}
        </div>
      </div>
    </Modal>
  )
}
