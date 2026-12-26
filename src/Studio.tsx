import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  Clapperboard,
  FileUp,
  LayoutGrid,
  LoaderCircle,
  Music,
  Paperclip,
  PenLine,
  Plus,
  Ratio,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import {
  emptyEpisode,
  episodeMinutePresets,
  episodeMinuteRange,
  episodeTargetSeconds,
  formatEpisodeMinutes,
  labels,
  makeProject,
  parseEpisodeMinutes,
  presets,
  ratios,
  stage,
} from './project.ts'
import {
  analyzeAudioFile,
  audioPlanSummary,
  formatTimecode,
  parseLyrics,
  type AudioPlan,
} from './audioVideo.ts'
import { NewStyle } from './NewStyle.tsx'
import { InspirationDialog } from './InspirationDialog.tsx'
import { readReference, readScript } from './importFiles.ts'
import { readCut } from './cutImport.ts'
import { importScript } from './skills.ts'
import { CheckBadge, Modal, Pop, useMediaUrl } from './ui.tsx'
import { Agents, SceneOption } from './Agents.tsx'
import { StyleBadge, StyleGuide } from './StyleBadge.tsx'
import { simpleScenesEnabled } from './simpleScenes.ts'
import { loadAgentDefaults, saveAgentDefaults, invalidOptions, type AgentSettings } from './agentSettings.ts'
import { canUse, message } from './api.ts'
import type { ApiSection, Connections } from './api.ts'
import { isTextCLI, type Project, type Reference, type Style } from './types.ts'

function orientation(ratio: string) {
  const [width, height] = ratio.split(':').map(Number)
  return width > height ? '横屏' : width < height ? '竖屏' : '方形'
}

type Props = {
  projects: Project[]
  styles: Style[]
  addStyle: (style: Style) => Promise<void>
  create: (p: Project, generate: boolean) => void
  open: (id: string) => void
  remove: (p: Project) => void
  notify: (text: string) => void
  configure: (section?: ApiSection) => void
  connections?: Connections
  library: () => void
  chosen?: Style
}

export function ProjectList({ projects, open, remove }: Pick<Props, 'projects' | 'open' | 'remove'>) {
  return (
    <div className="project-list">
      {projects.map((p) => (
        <article key={p.id}>
          <button className="project-card" onClick={() => open(p.id)}>
            <img src={p.assets.find((a) => a.image)?.image || p.style.image} alt="" />
            <div>
              <b>{p.title}</b>
              <small>
                {stage(p)} ·{' '}
                {p.audioPlan
                  ? `音频成片 · ${formatTimecode(p.audioPlan.duration)} · ${p.audioPlan.bpm} BPM`
                  : `${p.episodes.length} 集${p.episodeMinutes ? ' · 每集 ' + formatEpisodeMinutes(p.episodeMinutes) : ''}`}{' '}
                · {p.ratio}
              </small>
              <time>
                {new Date(p.updated).toLocaleString('zh-CN', {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </time>
            </div>
          </button>
          <button className="icon-btn" aria-label={'删除项目 ' + p.title} onClick={() => remove(p)}>
            <Trash2 size={15} />
          </button>
        </article>
      ))}
    </div>
  )
}

function sameStyle(style: Style, current?: Style) {
  return style.name === current?.name && style.image === current.image
}

export function StyleCards({
  styles,
  select,
  current,
}: {
  styles: Style[]
  select: (s: Style) => void
  current?: Style
}) {
  return (
    <div className="style-grid">
      {styles.map((s, index) => {
        const selected = sameStyle(s, current)
        return (
          <button
            key={index + ':' + s.name}
            className={'style-card ' + (selected ? 'selected' : '')}
            title={s.prompt}
            aria-pressed={selected}
            onClick={() => select(s)}
          >
            <img src={s.image} alt="" />
            <span className="style-name">{s.name}</span>
            <StyleBadge theme={s} />
            {selected && <CheckBadge />}
          </button>
        )
      })}
    </div>
  )
}

export function Studio({
  projects,
  styles,
  addStyle,
  create,
  open,
  remove,
  notify,
  configure,
  connections,
  library,
  chosen,
}: Props) {
  const [mode, setMode] = useState<'new' | 'upload' | 'audio'>('new')
  const [text, setText] = useState('')
  const [source, setSource] = useState('')
  const [filename, setFilename] = useState('')
  const [paste, setPaste] = useState(false)
  const [audioBlob, setAudioBlob] = useState<Blob>()
  const [audioPlan, setAudioPlan] = useState<AudioPlan>()
  const [lyrics, setLyrics] = useState('')
  const [audioBrief, setAudioBrief] = useState('')
  const audioUrl = useMediaUrl(audioBlob)
  const [refs, setRefs] = useState<Reference[]>([])
  const [loading, setLoading] = useState(false)
  const [drag, setDrag] = useState(false)
  const [style, setStyle] = useState(chosen || presets[0])
  useEffect(() => {
    if (chosen) setStyle(chosen)
  }, [chosen])
  useEffect(() => {
    setStyle((current) =>
      [...presets, ...styles].some((s) => sameStyle(s, current)) ? current : presets[0],
    )
  }, [styles])
  const [ratio, setRatio] = useState('9:16')
  const [audience, setAudience] = useState('中国大陆观众')
  const [count, setCount] = useState('3')
  const [episodeMinutes, setEpisodeMinutes] = useState('')
  const targetMinutes = parseEpisodeMinutes(episodeMinutes)
  const targetSeconds = episodeTargetSeconds(targetMinutes ?? undefined)
  const [defaults, setAgents] = useState(loadAgentDefaults)
  const { agents, agentOptions, mediaAgents, simpleScenes } = defaults
  const localVideo =
    mediaAgents.video.provider === 'comfyui' || mediaAgents.premiumVideo?.provider === 'comfyui'
  const [saveFailed, setSaveFailed] = useState(false)
  function changeAgents(settings: AgentSettings) {
    setAgents(settings)
    try {
      saveAgentDefaults(settings)
      setSaveFailed(false)
    } catch {
      setSaveFailed(true)
    }
  }
  const [dialog, setDialog] = useState<'styles' | 'custom' | 'settings' | 'sample' | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const lyricsFile = useRef<HTMLInputElement>(null)
  const cutFile = useRef<HTMLInputElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const writing = mode === 'new'
  const audioMode = mode === 'audio'
  const liveAudioPlan =
    audioPlan &&
    ({
      ...audioPlan,
      lyrics: undefined,
      timedLyrics: undefined,
      ...parseLyrics(lyrics, audioPlan.duration),
    } satisfies AudioPlan)
  const validBrief =
    !!audience.trim() && Number.isInteger(+count) && +count >= 1 && +count <= 100 && targetMinutes !== null
  const all = [...presets, ...styles]
  function choose(s: Style) {
    setStyle(s)
    setDialog(null)
  }
  async function importCut(input: HTMLInputElement) {
    const cut = input.files?.[0]
    input.value = ''
    if (!cut || loading) return
    setLoading(true)
    try {
      create(await readCut(cut, defaults), false)
    } catch (err) {
      notify(message(err))
    } finally {
      setLoading(false)
    }
  }
  async function load(list: FileList) {
    // FileList is live. Keep the files before resetting the input or leaving a drop event.
    const files = Array.from(list)
    if (!files.length || loading) return
    setLoading(true)
    try {
      if (audioMode) {
        if (files.length > 1) throw Error('请一次上传一个音频或歌词文件。')
        const f = files[0]
        if (/\.(?:lrc|txt)$/i.test(f.name)) {
          setLyrics(await readScript(f))
        } else {
          const result = await analyzeAudioFile(f, lyrics)
          setAudioBlob(result.audio)
          setAudioPlan(result.plan)
        }
      } else if (writing) {
        if (files.length + refs.length > 6) throw Error('最多添加 6 个参考文件。')
        const result = [...refs, ...(await Promise.all(files.map(readReference)))]
        if (result.reduce((n, r) => n + r.data.length, 0) > 30 * 1024 * 1024)
          throw Error('参考文件合计过大，请压缩后重试。')
        setRefs(result)
      } else {
        if (files.length > 1) throw Error('请一次上传一份剧本。')
        const input = await readScript(files[0])
        setSource(input)
        setFilename(files[0].name)
        setPaste(true)
      }
    } catch (err) {
      notify(message(err))
    } finally {
      setLoading(false)
    }
  }
  function submit() {
    if (audioMode) {
      if (!audioBlob || !liveAudioPlan) return notify('请先上传要生成视频的音频文件。')
      if (!canUse(agents.writer, connections)) {
        notify('请先接入 ' + labels[agents.writer] + ' 或选择离线演示。')
        configure()
        return
      }
      if (invalidOptions(agents.writer, agentOptions?.writer, connections)) {
        setDialog('settings')
        return
      }
      const title =
        audioBrief.match(/《([^》\n]{1,40})》/)?.[1] ||
        liveAudioPlan.fileName.replace(/\.[^.]+$/, '').trim().slice(0, 40) ||
        '音频短片'
      const musicEpisode = {
        ...emptyEpisode(),
        music: {
          prompt: '音频成片原声轨 · ' + liveAudioPlan.fileName,
          volume: 1,
          audio: audioBlob,
          primary: true,
        },
      }
      const p = makeProject({
        title,
        episodes: [musicEpisode],
        agents,
        style,
        ratio,
        prompt:
          audioBrief.trim() ||
          `按音频「${liveAudioPlan.fileName}」的节拍起伏、${style.name}画面风格与歌词意象，策划完整的视觉剧情、转场与踩点分镜。`,
        audience: audience.trim() || '中国大陆观众',
        episodeMinutes: Math.max(0.5, Math.min(30, +(liveAudioPlan.duration / 60).toFixed(1))),
        audioPlan: liveAudioPlan,
        references: [],
      })
      create({ ...p, mediaAgents, agentOptions, simpleScenes }, true)
      setAudioBlob(undefined)
      setAudioPlan(undefined)
      setLyrics('')
      setAudioBrief('')
      return
    }
    if (writing && !text.trim() && !refs.length) {
      area.current?.focus()
      return notify('请输入创作构想或添加参考文件。')
    }
    if (!writing && !source.trim()) return notify('请上传或粘贴剧本。')
    if (writing && !validBrief) {
      setDialog('settings')
      return
    }
    if (writing && isTextCLI(agents.writer)) {
      if (!text.trim() && !refs.some((ref) => ref.type === 'text')) {
        area.current?.focus()
        return notify(labels[agents.writer] + ' 仅支持文字，请输入构想、添加参考文本或更换编剧。')
      }
    } else if (
      writing &&
      refs.some((ref) => ref.type === 'video') &&
      !['demo', 'gemini'].includes(agents.writer)
    ) {
      return notify('视频参考需要选择 Gemini 编剧，请调整生成设置或移除视频。')
    }
    if (writing && !canUse(agents.writer, connections)) {
      notify('请先接入 ' + labels[agents.writer] + ' 或选择离线演示。')
      configure()
      return
    }
    if (writing && invalidOptions(agents.writer, agentOptions?.writer, connections)) {
      setDialog('settings')
      return
    }
    try {
      const episodes = writing ? Array.from({ length: +count }, emptyEpisode) : importScript(source)
      const title =
        (!writing && source.match(/^# (.+)/)?.[1]) ||
        (writing ? text : source).match(/《([^》\n]{1,40})》/)?.[1] ||
        (!writing && filename.replace(/\.[^.]+$/, '')) ||
        (writing ? '新剧本' : '导入的剧本')
      const p = makeProject({
        title,
        episodes,
        agents,
        style,
        ratio,
        prompt: writing ? text.trim() : '',
        audience: audience.trim(),
        episodeMinutes: writing ? (targetMinutes ?? undefined) : undefined,
        references: writing ? refs : [],
      })
      create({ ...p, mediaAgents, agentOptions, simpleScenes }, writing)
      if (writing) {
        setText('')
        setRefs([])
      } else {
        setSource('')
        setFilename('')
        setPaste(false)
      }
    } catch (err) {
      notify(message(err))
    }
  }
  function sample() {
    if (!validBrief) {
      setMode('new')
      setDialog('settings')
      return
    }
    setDialog('sample')
  }
  const inputTypes = '.txt,.docx,.pdf,.md,.markdown'
  return (
    <main className="studio">
      <div className="hero" />
      <div className="studio-content">
        <header className="welcome">
          <div className="eyebrow">
            <span />
            SHORT DRAMA STUDIO
          </div>
          <h1>短剧工作室</h1>
          <p>从一个想法，到一部短剧。</p>
        </header>
        <section
          className={'composer ' + (drag ? 'drag' : '')}
          onDragOver={(e) => {
            e.preventDefault()
            setDrag(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDrag(false)
            void load(e.dataTransfer.files)
          }}
        >
          <div className="row spread">
            <nav className="row writing-tabs">
              {(['new', 'upload', 'audio'] as const).map((m) => (
                <button
                  key={m}
                  disabled={loading}
                  className={mode === m ? 'active' : ''}
                  onClick={() => setMode(m)}
                >
                  {m === 'new' ? <PenLine /> : m === 'upload' ? <FileUp /> : <Music />}
                  {m === 'new' ? '剧本创作' : m === 'upload' ? '上传剧本' : '音频成片'}
                </button>
              ))}
            </nav>
            {writing && (
              <button className="soft example" disabled={loading} onClick={sample}>
                <Sparkles size={15} />
                试试示例
              </button>
            )}
          </div>
          <input
            hidden
            ref={file}
            type="file"
            multiple={writing}
            accept={
              audioMode
                ? 'audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac,.webm'
                : inputTypes +
                  (writing ? ',image/png,image/jpeg,image/webp,video/mp4,video/webm,video/quicktime' : '')
            }
            onChange={(e) => {
              if (e.target.files) void load(e.target.files)
              e.target.value = ''
            }}
          />
          {audioMode && (
            <input
              hidden
              ref={lyricsFile}
              type="file"
              accept=".lrc,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void readScript(f).then(setLyrics, (err) => notify(message(err)))
              }}
            />
          )}
          {loading ? (
            <div className="drop">
              <LoaderCircle className="spin" />
              {audioMode ? '正在解析音频节拍与能量段落' : '正在读取文件'}
            </div>
          ) : audioMode ? (
            liveAudioPlan ? (
              <div className="audio-workbench">
                <div className="audio-summary">
                  <div className="row spread">
                    <div>
                      <strong>{liveAudioPlan.fileName}</strong>
                      <small>{audioPlanSummary(liveAudioPlan)}</small>
                    </div>
                    <div className="row">
                      <button className="soft" onClick={() => file.current?.click()}>
                        更换音频
                      </button>
                      <button
                        className="icon-btn"
                        aria-label="移除音频"
                        onClick={() => {
                          setAudioBlob(undefined)
                          setAudioPlan(undefined)
                        }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  </div>
                  <small>{liveAudioPlan.mood}</small>
                  {audioUrl && <audio controls src={audioUrl} className="audio-preview" />}
                  <div className="row wrap audio-sections">
                    {liveAudioPlan.sections.map((s, i) => (
                      <span key={i} className={'audio-section-pill energy-' + s.energy}>
                        {formatTimecode(s.start)} {s.label}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="audio-inputs">
                  <label>
                    <span className="row spread">
                      <span>歌词（可选，支持 LRC 时间轴或纯文本）</span>
                      <button
                        type="button"
                        className="soft"
                        onClick={() => lyricsFile.current?.click()}
                      >
                        导入 LRC / TXT
                      </button>
                    </span>
                    <textarea
                      aria-label="歌词内容"
                      rows={4}
                      value={lyrics}
                      maxLength={20000}
                      placeholder="粘贴带时间轴的 LRC（如 [00:12.50] 霓虹落进雨里）或纯文本歌词；纯音乐可留空…"
                      onChange={(e) => setLyrics(e.target.value)}
                    />
                  </label>
                  <label>
                    <span>剧情主题与画面方向（可选）</span>
                    <textarea
                      aria-label="音频剧情方向"
                      rows={2}
                      value={audioBrief}
                      maxLength={8000}
                      placeholder="例如：写一段赛博雨夜追逐与重逢，副歌爆发处用瞳孔匹配剪辑切入异世界；留空则由 Agent 自动策划…"
                      onChange={(e) => setAudioBrief(e.target.value)}
                    />
                  </label>
                </div>
              </div>
            ) : (
              <div className="drop">
                <div className="row">
                  <button className="btn" onClick={() => file.current?.click()}>
                    <Music size={15} />
                    上传音频
                  </button>
                </div>
                <small>
                  拖入 MP3、WAV、M4A、OGG 或 FLAC（最长 10 分钟），自动识别 BPM、能量段落与踩点，由 Agent
                  设计剧本、转场和踩点分镜
                </small>
              </div>
            )
          ) : writing ? (
            <>
              <textarea
                ref={area}
                aria-label="创作构想"
                className="idea"
                value={text}
                maxLength={92500}
                placeholder="写下你的故事灵感，或添加剧本、图片、视频作为参考…"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit()
                }}
              />
              {!!refs.length && (
                <div className="row wrap refs">
                  {refs.map((r, i) => (
                    <button
                      key={i}
                      className="chip"
                      title={'移除 ' + r.name}
                      onClick={() => setRefs(refs.filter((_, j) => j !== i))}
                    >
                      {r.type === 'image' ? <img src={r.data} alt="" /> : <Paperclip size={13} />}
                      <span>{r.name}</span>
                      <X size={13} />
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : paste ? (
            <>
              <textarea
                autoFocus
                className="idea"
                value={source}
                aria-label="剧本原文"
                maxLength={1000000}
                placeholder="在这里粘贴剧本原文，支持按「第 1 集」等标题自动分集…"
                onChange={(e) => setSource(e.target.value)}
              />
              <div className="row refs">
                <small>
                  {filename} {source.length.toLocaleString()} 字
                </small>
                <button
                  className="soft"
                  onClick={() => {
                    setSource('')
                    setFilename('')
                    setPaste(false)
                  }}
                >
                  重新选择
                </button>
              </div>
            </>
          ) : (
            <div className="drop">
              <div className="row">
                <button className="btn" onClick={() => file.current?.click()}>
                  <Upload size={15} />
                  上传文件
                </button>
                <button className="btn" onClick={() => setPaste(true)}>
                  粘贴文本
                </button>
              </div>
              <small>拖入 TXT、DOCX、PDF 或 Markdown，最多 100 万字</small>
            </div>
          )}
          <div className="row spread controls">
            <div className="row wrap">
              {writing && (
                <button
                  className="chip attach"
                  title="添加参考剧本、图片或视频"
                  onClick={() => file.current?.click()}
                >
                  <Plus size={16} />
                  参考
                </button>
              )}
              <button className="chip" onClick={() => setDialog('styles')}>
                <img alt="" src={style.image} />
                {style.name}
              </button>
              <Pop icon={<Ratio size={16} />} label={ratio + ' ' + orientation(ratio)} title="画面比例">
                {(close) => (
                  <>
                    <small>画面比例</small>
                    <div className="ratios">
                      {ratios.map((r) => (
                        <button
                          key={r}
                          aria-label={r}
                          aria-description={orientation(r)}
                          aria-pressed={ratio === r}
                          onClick={() => {
                            setRatio(r)
                            close()
                          }}
                          className={ratio === r ? 'on' : ''}
                        >
                          <i
                            style={{
                              aspectRatio: r.replace(':', '/'),
                              ...(+r.split(':')[0] > +r.split(':')[1] ? { width: 23 } : { height: 19 }),
                            }}
                          />
                          <strong>{r}</strong>
                          <small>{orientation(r)}</small>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </Pop>
              <button className="chip" title="生成设置" onClick={() => setDialog('settings')}>
                <SlidersHorizontal size={15} />
                <span>{labels[agents.writer]}</span>
                {writing
                  ? ' · ' +
                    count +
                    ' 集' +
                    (targetMinutes ? ' · 每集 ' + formatEpisodeMinutes(targetMinutes) : '')
                  : ''}
              </button>
              {localVideo && (
                <SceneOption
                  compact
                  local
                  checked={simpleScenes}
                  change={(enabled) => changeAgents({ ...defaults, simpleScenes: enabled })}
                />
              )}
            </div>
            <button className="primary submit" disabled={loading} onClick={submit}>
              {writing ? '生成大纲' : audioMode ? '生成音频剧本' : '进入画布'} <ArrowUp size={18} />
            </button>
          </div>
        </section>
        <section className="shelf">
          <div className="row spread">
            <div className="row wrap">
              <h2>画面风格</h2>
              <StyleGuide />
            </div>
            <button className="soft" onClick={() => setDialog('styles')}>
              <LayoutGrid size={14} />
              全部风格
              <ChevronRight size={14} />
            </button>
          </div>
          <StyleCards
            styles={presets.some((s) => sameStyle(s, style)) ? presets : [...presets.slice(0, -1), style]}
            select={choose}
            current={style}
          />
        </section>
        <section className="shelf">
          <div className="row spread">
            <h2>最近项目</h2>
            <div className="row wrap">
              <input
                ref={cutFile}
                type="file"
                hidden
                accept=".muxucut"
                onChange={(e) => void importCut(e.currentTarget)}
              />
              <button
                className="soft"
                disabled={loading}
                title="将 .muxucut 另存为新项目，保留原项目"
                onClick={() => cutFile.current?.click()}
              >
                <FileUp size={14} /> 导入成片工程
              </button>
              <button className="soft" onClick={library}>
                查看全部 <ChevronRight size={14} />
              </button>
            </div>
          </div>
          {projects.length ? (
            <ProjectList projects={projects.slice(0, 6)} open={open} remove={remove} />
          ) : (
            <div className="project-empty">
              <Clapperboard />
              <span>还没有项目，创建后会自动保存在本机</span>
              <button className="soft" disabled={loading} onClick={sample}>
                载入示例
                <ArrowRight size={14} />
              </button>
            </div>
          )}
        </section>
      </div>
      {dialog === 'sample' && (
        <InspirationDialog
          brief={{
            style,
            audience: audience.trim(),
            count: +count,
            ratio,
            episodeMinutes: targetMinutes ?? undefined,
            simpleScenes: simpleScenesEnabled(defaults),
          }}
          writer={agents.writer}
          writerOptions={agentOptions?.writer}
          connections={connections}
          configure={configure}
          close={() => setDialog(null)}
          occupied={!!text}
          apply={(value) => {
            setMode('new')
            setText((current) => (current === text ? value : current))
            setDialog(null)
            requestAnimationFrame(() => area.current?.focus())
          }}
        />
      )}
      {dialog === 'settings' && (
        <Modal title="生成设置" wide close={() => setDialog(null)}>
          <div className="stack">
            {writing && (
              <div className="brief-settings">
                <label>
                  面向观众
                  <input
                    value={audience}
                    maxLength={100}
                    list="audiences"
                    onChange={(e) => setAudience(e.target.value)}
                  />
                </label>
                <datalist id="audiences">
                  <option>中国大陆观众</option>
                  <option>海外观众</option>
                  <option>年轻女性</option>
                  <option>家庭观众</option>
                </datalist>
                <label>
                  生成集数
                  <div className="row">
                    <input
                      type="range"
                      min={1}
                      max={100}
                      value={count}
                      onChange={(e) => setCount(e.target.value)}
                    />
                    <input
                      type="number"
                      aria-label="集数"
                      min={1}
                      max={100}
                      value={count}
                      onChange={(e) => setCount(e.target.value)}
                    />{' '}
                    集
                  </div>
                </label>
                <div className="brief-duration">
                  <label>
                    每集目标时长
                    <div className="row wrap">
                      <input
                        type="number"
                        aria-label="每集目标时长"
                        min={episodeMinuteRange.min}
                        max={episodeMinuteRange.max}
                        step={0.5}
                        placeholder="不限"
                        value={episodeMinutes}
                        onChange={(e) => setEpisodeMinutes(e.target.value)}
                      />
                      <span>分钟</span>
                      <div className="row wrap brief-presets">
                        <button
                          type="button"
                          className={'soft' + (episodeMinutes.trim() === '' ? ' active' : '')}
                          onClick={() => setEpisodeMinutes('')}
                        >
                          不限
                        </button>
                        {episodeMinutePresets.map((m) => (
                          <button
                            type="button"
                            key={m}
                            className={'soft' + (targetMinutes === m ? ' active' : '')}
                            onClick={() => setEpisodeMinutes(String(m))}
                          >
                            {m} 分
                          </button>
                        ))}
                      </div>
                    </div>
                  </label>
                  <small className={targetMinutes === null ? 'warn' : ''}>
                    {targetMinutes === null
                      ? `请输入 ${episodeMinuteRange.min} 至 ${episodeMinuteRange.max} 分钟（最多一位小数），或留空不限。`
                      : targetSeconds
                        ? `每集约 ${targetSeconds} 秒，大纲、正文与分镜将按该体量规划节奏。`
                        : '留空则由编剧与分镜导演按剧情自由把握每集时长。'}
                  </small>
                </div>
              </div>
            )}
            <Agents
              agents={agents}
              agentOptions={agentOptions}
              mediaAgents={mediaAgents}
              simpleScenes={simpleScenes}
              change={changeAgents}
              connections={connections}
              configure={configure}
              scope="defaults"
              saveFailed={saveFailed}
            />
            <small>离线演示使用故事模板，离线预演制作示意图和动态分镜。</small>
            <button className="primary" disabled={writing && !validBrief} onClick={() => setDialog(null)}>
              <Check size={16} />
              完成
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'styles' && (
        <Modal title="选择画面风格" wide close={() => setDialog(null)}>
          <div className="stack">
            <StyleGuide />
            <StyleCards styles={all} current={style} select={choose} />
            <button className="btn" onClick={() => setDialog('custom')}>
              <Plus size={16} />
              自定义风格
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'custom' && (
        <NewStyle
          close={() => setDialog('styles')}
          styles={all}
          defaults={defaults}
          connections={connections}
          configure={configure}
          save={async (s) => {
            await addStyle(s)
            choose(s)
          }}
        />
      )}
    </main>
  )
}
