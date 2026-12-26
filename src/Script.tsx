import { useState } from 'react'
import { BookOpen, Check, ChevronLeft, Download, FileText, RotateCcw, X } from 'lucide-react'
import { audioPlanSummary, formatTimecode } from './audioVideo.ts'
import { download, formatEpisodeMinutes, hasBody, restore, scriptText } from './project.ts'
import type { Episode, Project, Version } from './types.ts'
import { Modal } from './ui.tsx'

export type ScriptProps = {
  p: Project
  index: number
  setIndex: (i: number) => void
  update: (patch: Partial<Project>, label?: string) => void
  busy: boolean
  outline: boolean
  setOutline: (v: boolean) => void
}

function Grow({
  text,
  onChange,
  onSave,
  placeholder,
  busy,
}: {
  text: string
  onChange: (s: string) => void
  onSave: () => void
  placeholder: string
  busy: boolean
}) {
  return (
    <textarea
      aria-label={placeholder}
      className="grow"
      value={text}
      placeholder={placeholder}
      ref={(el) => {
        if (el && el.offsetWidth) {
          el.style.height = 'auto'
          el.style.height = el.scrollHeight + 2 + 'px'
        }
      }}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onSave}
      disabled={busy}
    />
  )
}

export function ScriptEditor({ p, index, setIndex, update, busy, outline, setOutline }: ScriptProps) {
  const episode = p.episodes[index]
  const count = p.episodes.filter(hasBody).length
  function change(i: number, patch: Partial<Episode>) {
    update({
      episodes: p.episodes.map((e, j) => (i === j ? { ...e, ...patch } : e)),
      stale: p.stale || (!!p.assets.length && patch.body !== undefined),
    })
  }
  function jump(i: number) {
    setIndex(i)
    if (outline)
      document.getElementById(p.id + '-' + i)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  function save(i: number) {
    update({}, '编辑第 ' + (i + 1) + ' 集' + (outline ? '大纲' : '正文'))
  }
  function exportText() {
    const url = URL.createObjectURL(new Blob([scriptText(p)], { type: 'text/markdown;charset=utf-8' }))
    download(url, p.title + '.md')
    setTimeout(() => URL.revokeObjectURL(url), 3000)
  }
  return (
    <div className="script-layout">
      <aside className="directory">
        <h4>剧本目录</h4>
        <button className={outline ? 'on' : ''} onClick={() => setOutline(true)}>
          <BookOpen size={16} />
          故事大纲
        </button>
        <div className="row spread">
          <h4>剧本正文</h4>
          <small>
            {count} / {p.episodes.length}
          </small>
        </div>
        {p.episodes.map((e, i) => (
          <button
            key={i}
            className={!outline && i === index ? 'on' : ''}
            onClick={() => {
              setOutline(false)
              setIndex(i)
            }}
          >
            <span>
              第 {i + 1} 集　{e.title}
            </span>
            {hasBody(e) && <Check size={13} />}
          </button>
        ))}
      </aside>
      <section className="script-page" key={outline ? 'outline' : index}>
        <div className="manuscript">
          <div className="row spread">
            <div className="row">
              <h2>{outline ? '故事大纲' : '剧本正文'}</h2>
              <select
                value={outline ? -1 : index}
                aria-label="切换章节"
                onChange={(e) => {
                  const i = +e.target.value
                  setOutline(i === -1)
                  if (i >= 0) setIndex(i)
                }}
              >
                <option value={-1}>全剧 · {p.episodes.length} 集</option>
                {p.episodes.map((_, i) => (
                  <option value={i} key={i}>
                    第 {i + 1} 集
                  </option>
                ))}
              </select>
            </div>
            <button className="btn" onClick={exportText}>
              <Download size={14} />
              导出剧本
            </button>
          </div>
          <div className="row spread caption">
            <small>
              {outline
                ? busy
                  ? '制作期间可切换分集查看剧本'
                  : '点击分集标题或段落即可修改'
                : '当前集 ' + episode.body.length.toLocaleString() + ' 字'}
            </small>
            <small>
              {p.style.name} · {p.ratio}
              {p.audioPlan
                ? ' · 音频 ' + formatTimecode(p.audioPlan.duration) + ' · ' + p.audioPlan.bpm + ' BPM'
                : p.episodeMinutes
                  ? ' · 每集约 ' + formatEpisodeMinutes(p.episodeMinutes)
                  : ''}
            </small>
          </div>
          {p.audioPlan && (
            <div className="audio-script-bar">
              <small>
                <strong>音频成片</strong> · {p.audioPlan.fileName} · {audioPlanSummary(p.audioPlan)}
              </small>
              <div className="row wrap audio-sections">
                {p.audioPlan.sections.map((s, i) => (
                  <span key={i} className={'audio-section-pill energy-' + s.energy}>
                    {formatTimecode(s.start)}–{formatTimecode(s.end)} {s.label}
                  </span>
                ))}
              </div>
            </div>
          )}
          <article className="paper">
            {p.episodes.map(
              (e, i) =>
                (outline || i === index) && (
                  <div id={p.id + '-' + i} key={i} onFocus={() => setIndex(i)} className="chapter">
                    <div className="row">
                      <strong>第 {i + 1} 集</strong>
                      <input
                        aria-label={'第 ' + (i + 1) + ' 集标题'}
                        disabled={busy}
                        value={e.title}
                        maxLength={100}
                        onChange={(ev) => change(i, { title: ev.target.value })}
                        onBlur={() => save(i)}
                        placeholder="分集标题"
                      />
                    </div>
                    <Grow
                      text={outline ? e.outline : e.body}
                      onChange={(s) => change(i, outline ? { outline: s } : { body: s })}
                      placeholder={
                        outline
                          ? '输入分集大纲，或让编剧生成全剧大纲…'
                          : '在这里写下场景、人物、动作和对白，或由编剧生成本集正文…'
                      }
                      busy={busy}
                      onSave={() => save(i)}
                    />
                  </div>
                ),
            )}
          </article>
          {!outline && (
            <div className="row spread foot">
              <button className="soft" onClick={() => setOutline(true)}>
                <ChevronLeft size={15} />
                返回大纲
              </button>
              {index + 1 < p.episodes.length && (
                <button className="btn" onClick={() => jump(index + 1)}>
                  查看下一集
                </button>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

export function History({
  p,
  close,
  update,
  busy,
}: Pick<ScriptProps, 'p' | 'update' | 'busy'> & { close: () => void }) {
  const [preview, setPreview] = useState<Version>()
  return (
    <aside className="history">
      <header className="row spread">
        <h3>剧本修改历史</h3>
        <button className="icon-btn" onClick={close} aria-label="关闭历史">
          <X />
        </button>
      </header>
      {p.versions.length === 0 && <small>编辑或生成剧本后将在此保存版本。</small>}
      {p.versions.map((v, i) => (
        <button key={i} className="revision" onClick={() => setPreview(v)}>
          <FileText size={16} />
          <div>
            <b>{v.label}</b>
            <small>{new Date(v.time).toLocaleString('zh-CN')}</small>
          </div>
        </button>
      ))}
      {preview && (
        <Modal title="查看历史版本" wide close={() => setPreview(undefined)}>
          <div className="stack">
            <pre className="version-text">{scriptText(preview)}</pre>
            <small>只恢复剧本，保留现有资产与分镜。恢复之前的内容也会保存在历史里。</small>
            <button
              className="primary"
              disabled={busy}
              onClick={() => {
                update(restore(p, preview))
                close()
              }}
            >
              <RotateCcw size={16} />
              恢复此版本
            </button>
          </div>
        </Modal>
      )}
    </aside>
  )
}

export function Memory({ p, close, update }: Pick<ScriptProps, 'p' | 'update'> & { close: () => void }) {
  const [text, setText] = useState(p.memory)
  const [enabled, setEnabled] = useState(p.memoryEnabled)
  const bytes = new TextEncoder().encode(text).length
  return (
    <Modal title="项目记忆" close={close}>
      <div className="stack">
        <small>写下这个项目的全局提示词。启用后，所有创作助手都会在下一次模型生成时使用。</small>
        <label>
          记忆内容
          <textarea
            rows={9}
            value={text}
            placeholder="例如，女主角始终穿蓝色外套，画面保持写实风格…"
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <div className="row spread">
          <small className={bytes > 16384 ? 'warn' : ''}>{bytes} / 16384 字节</small>
          <label className="row">
            <input type="checkbox" checked={enabled} onChange={() => setEnabled(!enabled)} />
            {enabled ? '已启用' : '已暂停'}
          </label>
        </div>
        <div className="row spread">
          <button className="soft warn" onClick={() => setText('')}>
            清空
          </button>
          <button
            className="primary"
            disabled={bytes > 16384}
            onClick={() => {
              update({ memory: text, memoryEnabled: enabled })
              close()
            }}
          >
            保存记忆
          </button>
        </div>
      </div>
    </Modal>
  )
}
