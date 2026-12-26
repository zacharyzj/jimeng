import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { observeCards } from './observeCards.ts'
import {
  ArrowUpRight,
  Box,
  Clapperboard,
  Download,
  FileText,
  FolderOpen,
  MapPin,
  Play,
  Search,
  Trash2,
  UserRound,
  X,
} from 'lucide-react'
import type { Asset, Project, Reference, Style } from './types.ts'
import { download, presets } from './project.ts'
import { Modal, useMediaUrl } from './ui.tsx'
import { isPreview } from './videoSource.ts'
import { StyleBadge } from './StyleBadge.tsx'
import './library.css'

type Props = {
  projects: Project[]
  styles: Style[]
  open: (id: string) => void
  choose: (s: Style) => void
  removeStyle: (name: string) => void
}
type Item = {
  key: string
  project: Project
  kind: Asset['kind'] | 'video' | 'reference'
  name: string
  description: string
  type: Reference['type']
  source?: string | Blob
  cover?: string
}

const labels = {
  all: '全部',
  character: '角色',
  scene: '场景',
  prop: '道具',
  video: '视频',
  reference: '参考文件',
}
const icons = { character: UserRound, scene: MapPin, prop: Box, reference: FileText, video: Clapperboard }

function collect(projects: Project[]) {
  const items: Item[] = []
  for (const project of projects) {
    for (const a of project.assets) {
      items.push({
        key: `${project.id}:asset:${a.id}`,
        project,
        kind: a.kind,
        name: [a.name, a.variant].filter(Boolean).join(' · '),
        description: a.description,
        type: 'image',
        source: a.image,
      })
    }
    project.episodes.forEach((e, i) =>
      e.shots.forEach((s, j) => {
        if (s.video)
          items.push({
            key: `${project.id}:video:${i}:${s.id}`,
            project,
            kind: 'video',
            type: 'video',
            source: s.video,
            cover: s.videoOutdated || s.framesOutdated ? undefined : s.firstFrame || s.keyFrame,
            name: `第 ${i + 1} 集 · 镜头 ${j + 1} · ${s.scene}` + (isPreview(s) ? ' · 离线预演' : ''),
            description: [s.camera, s.description, s.dialogue].filter(Boolean).join('\n'),
          })
      }),
    )
    project.references.forEach((ref, i) =>
      items.push({
        key: `${project.id}:reference:${i}`,
        project,
        kind: 'reference',
        name: ref.name,
        type: ref.type,
        description: ref.type === 'text' ? ref.data : '',
        source: ref.type === 'text' ? undefined : ref.data,
      }),
    )
  }
  return items
}

function save(item: Item, media?: string) {
  if (media) {
    const mime = item.source instanceof Blob ? item.source.type : media
    const ext = mime.match(/(?:^|data:)\w+\/([\w-]+)/)?.[1] || (item.type === 'video' ? 'mp4' : 'png')
    download(media, item.kind === 'reference' ? item.name : item.name + '.' + ext)
    return
  }
  const url = URL.createObjectURL(new Blob([item.description], { type: 'text/plain;charset=utf-8' }))
  download(url, item.name.replace(/\.(docx|pdf|txt|md|markdown)$/i, '') + '.txt')
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function ThumbnailMedia({ item }: { item: Item }) {
  const [failed, setFailed] = useState<string>()
  const cover = item.cover !== failed ? item.cover : undefined
  const url = useMediaUrl(cover || item.source)
  if (cover) return <img src={cover} alt="" onError={() => setFailed(cover)} />
  if (item.type === 'image') return <img loading="lazy" src={url} alt="" />
  return url ? <video muted preload="metadata" src={url} /> : null
}

const Thumbnail = memo(function Thumbnail({
  item,
  watch,
}: {
  item: Item
  watch: ReturnType<typeof observeCards>
}) {
  const Icon = icons[item.kind]
  const target = useRef<HTMLDivElement>(null)
  const [near, show] = useState(false)
  useEffect(() => {
    if (item.type === 'video' && target.current) return watch(target.current, show)
  }, [item.type, watch])
  return (
    <div className="lib-thumb" ref={target}>
      {item.source ? (
        <>
          {(item.type !== 'video' || near) && <ThumbnailMedia item={item} />}
          {item.type === 'video' && (
            <span className="lib-play">
              <Play size={18} fill="currentColor" />
            </span>
          )}
        </>
      ) : (
        <>
          <Icon size={28} strokeWidth={1.4} />
          <small>{item.type === 'text' ? '剧本文本' : '待补齐形象图'}</small>
        </>
      )}
      <span className="lib-tag">{labels[item.kind]}</span>
    </div>
  )
})

export function Library({ projects, styles, open, choose, removeStyle }: Props) {
  const items = useMemo(() => collect(projects), [projects])
  const watch = useMemo(() => observeCards('.lib', 220), [])
  const themes = [...styles, ...presets]
  const [showStyles, setShowStyles] = useState(items.length === 0)
  const [kind, setKind] = useState<keyof typeof labels>('all')
  const [projectId, setProjectId] = useState('')
  const [query, setQuery] = useState('')
  const [item, inspect] = useState<Item>()
  const mediaUrl = useMediaUrl(item?.source)
  const [style, preview] = useState<Style>()
  const term = query.trim().toLowerCase()
  const matches = (s: string) => !term || s.toLowerCase().includes(term)
  const filtered = items.filter(
    (a) =>
      (!projectId || a.project.id === projectId) &&
      (kind === 'all' || a.kind === kind) &&
      (matches(a.name) || matches(a.project.title) || matches(a.description)),
  )
  const visible = themes.filter((s) => matches(s.name) || matches(s.prompt))
  const empty = showStyles ? !visible.length : !filtered.length
  function switchTab(styles: boolean) {
    setShowStyles(styles)
    setQuery('')
  }
  function reset() {
    setQuery('')
    setKind('all')
    setProjectId('')
  }

  return (
    <main className="page lib">
      <div className="row spread lib-heading">
        <h1>资产与主题</h1>
        <div className="row lib-search">
          <Search size={17} />
          <input
            aria-label={showStyles ? '搜索风格' : '搜索资产'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={showStyles ? '搜索风格名称、提示词' : '搜索项目、资产或参考文件'}
          />
          {query && (
            <button aria-label="清空搜索" className="icon-btn" onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="row lib-tabs">
        <button aria-pressed={!showStyles} onClick={() => switchTab(false)}>
          项目资产 <span>{items.length}</span>
        </button>
        <button aria-pressed={showStyles} onClick={() => switchTab(true)}>
          风格主题 <span>{themes.length}</span>
        </button>
      </div>
      {!showStyles && (
        <div className="row spread lib-tools">
          <div className="row lib-filters">
            {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
              <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
                {labels[k]}
              </button>
            ))}
          </div>
          <select aria-label="选择项目" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">全部项目</option>
            {projects.map((p) => (
              <option value={p.id} key={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>
      )}
      {empty ? (
        <div className="lib-empty">
          <FolderOpen size={36} strokeWidth={1.3} />
          {!showStyles && !items.length ? (
            <>
              <b>还没有项目资产</b>
              <p>上传的参考文件、剧本分析出的角色和场景、生成的视频会保存在这里。</p>
              <button className="btn" onClick={() => switchTab(true)}>
                挑选创作风格
              </button>
            </>
          ) : (
            <>
              <b>未找到匹配的{showStyles ? '风格' : '资产'}</b>
              <button className="btn" onClick={reset}>
                清除筛选
              </button>
            </>
          )}
        </div>
      ) : showStyles ? (
        <div className="lib-grid lib-themes">
          {visible.map((s) => (
            <button
              className="lib-card"
              key={(styles.includes(s) ? 'custom:' : 'builtin:') + s.name}
              onClick={() => preview(s)}
            >
              <div className="lib-thumb">
                <img loading="lazy" src={s.image} alt="" />
                {styles.includes(s) ? <span className="lib-tag">自定义</span> : <StyleBadge theme={s} />}
              </div>
              <div className="lib-caption">
                <div className="row spread">
                  <b>{s.name}</b>
                  <ArrowUpRight size={17} />
                </div>
                <p>{s.prompt}</p>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="lib-grid">
          {filtered.map((a) => (
            <button key={a.key} className="lib-card" onClick={() => inspect(a)}>
              <Thumbnail item={a} watch={watch} />
              <div className="lib-caption">
                <b>{a.name}</b>
                <small>{a.project.title}</small>
              </div>
            </button>
          ))}
        </div>
      )}
      {item && (
        <Modal title={item.name} close={() => inspect(undefined)} wide>
          <div className="lib-details stack">
            {item.source &&
              (item.type === 'video' ? (
                <video controls src={mediaUrl} />
              ) : (
                <img src={mediaUrl} alt={item.name} />
              ))}
            <small>
              {item.project.title} · {labels[item.kind]}
            </small>
            {item.description && <p>{item.description}</p>}
            <div className="row spread">
              <button
                className="btn"
                disabled={!item.source && !item.description}
                onClick={() => save(item, mediaUrl)}
              >
                <Download size={15} />
                {item.source ? '下载文件' : '下载文本'}
              </button>
              <button className="primary" onClick={() => open(item.project.id)}>
                打开项目 <ArrowUpRight size={16} />
              </button>
            </div>
          </div>
        </Modal>
      )}
      {style && (
        <Modal title={style.name} close={() => preview(undefined)}>
          <div className="lib-details stack">
            <img src={style.image} alt={style.name} />
            <div>
              <small>风格提示词</small>
              <p>{style.prompt}</p>
            </div>
            <div className="row spread">
              {styles.includes(style) ? (
                <button
                  className="btn"
                  onClick={() => {
                    if (confirm(`移除风格「${style.name}」？已使用此风格的项目会保留原设置。`)) {
                      removeStyle(style.name)
                      preview(undefined)
                    }
                  }}
                >
                  <Trash2 size={15} />
                  移除风格
                </button>
              ) : (
                <small>内置风格</small>
              )}
              <button className="primary" onClick={() => choose(style)}>
                使用风格 <ArrowUpRight size={16} />
              </button>
            </div>
          </div>
        </Modal>
      )}
    </main>
  )
}
