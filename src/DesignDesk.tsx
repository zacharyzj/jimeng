import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Columns2,
  GripVertical,
  ImagePlus,
  Minus,
  PanelsTopLeft,
  X,
} from 'lucide-react'
import { canUse, type Connections } from './api.ts'
import { invalidOptions } from './agentSettings.ts'
import { background, type ManualTask, type TaskHandle } from './background.ts'
import { mediaAgent, mediaReady, mediaSummary } from './media.ts'
import { labels, written } from './project.ts'
import { storyboardService } from './StoryboardImages.tsx'
import type { Asset, Project } from './types.ts'
import './designDesk.css'

export type DeskTarget = { kind: 'shots' | 'frames'; index: number } | { kind: 'image'; assetId: string }
export type DeskOpen = DeskTarget | { kind: 'choose' }
export type DeskEdit = {
  shotId?: string
  description: string
  dialogue?: string
  baseDescription: string
  baseDialogue?: string
}

type Actions = {
  p: Project
  connections?: Connections
  deskDirty: (projectId: string, paneId: string, dirty: boolean) => void
  canRun: (target: DeskTarget, edit?: boolean) => boolean
  submit: (target: DeskTarget, note: string) => void
  save: (target: DeskTarget, edit: DeskEdit) => boolean
}

type Props = Actions & {
  visible: boolean
  target?: DeskOpen
  consumed: () => void
  hide: () => void
}

const kinds = { character: '角色', scene: '场景', prop: '道具' }
const assetTitle = (a: Asset) => [kinds[a.kind], a.name, a.variant].filter(Boolean).join(' · ')
const episodeTitle = (p: Project, i: number) =>
  ['第 ' + (i + 1) + ' 集', p.episodes[i]?.title].filter(Boolean).join(' · ')
const deskId = (t: DeskTarget) => (t.kind === 'image' ? 'asset-' + t.assetId : 'episode-' + t.index)

function matches(t: DeskTarget, job: ManualTask) {
  if (!job.desk) return false
  if (t.kind === 'image') return job.kind === 'image' && t.assetId === job.assetId
  return (job.kind === 'shots' || job.kind === 'frames') && job.episode === t.index + 1
}

type Pane = { id: string; target: DeskTarget; minimized: boolean }
type Point = { x: number; y: number }
type Bounds = { width: number; height: number }

export function DesignDesk({ visible, target, consumed, hide, ...actions }: Props) {
  const { p } = actions
  const [panes, setPanes] = useState<Pane[]>([])
  const [front, setFront] = useState('')
  const [index, setIndex] = useState(0)
  const [assetId, setAsset] = useState('')
  const [layout, arrange] = useState(0)
  const [focusRequest, reveal] = useState(0)
  const surface = useRef<HTMLDivElement>(null)
  const [size, measure] = useState<Bounds>({ width: 0, height: 0 })
  useSyncExternalStore(background.subscribe, background.snapshot)

  function open(t: DeskTarget) {
    const id = deskId(t)
    const pane = { id, target: t, minimized: false }
    setPanes((prev) =>
      prev.some((item) => item.id === id)
        ? prev.map((item) => (item.id === id ? pane : item))
        : [...prev, pane],
    )
    setFront(id)
    reveal((n) => n + 1)
    if (t.kind === 'image') setAsset(t.assetId)
    else setIndex(t.index)
  }
  function remove(id: string, minimize: boolean) {
    const next = minimize
      ? panes.map((item) => (item.id === id ? { ...item, minimized: true } : item))
      : panes.filter((item) => item.id !== id)
    setPanes(next)
    const top = next.findLast((item) => !item.minimized)
    if (front === id) setFront(top?.id || '')
    if (minimize && !top) hide()
  }
  useEffect(() => {
    if (!visible || !target) return
    if (target.kind !== 'choose') open(target)
    else if (panes.length && !front) open(panes[panes.length - 1].target)
    consumed()
  }, [target, visible])

  useLayoutEffect(() => {
    const el = surface.current
    if (!visible || !el) return
    const resize = () => measure({ width: el.clientWidth, height: el.clientHeight })
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [visible])

  if (!visible && !panes.length) return null
  const selected = p.assets.some((a) => a.id === assetId) ? assetId : p.assets[0]?.id
  const episode = p.episodes[index] ? index : 0
  const compact = size.width < 660
  const handles = background.forProject(p.id)
  const windows = panes.map((pane) => {
    const t = pane.target
    const asset = t.kind === 'image' ? p.assets.find((a) => a.id === t.assetId) : undefined
    const name = t.kind === 'image' ? (asset ? assetTitle(asset) : '已删除的资产') : episodeTitle(p, t.index)
    const task = handles.find((handle) => matches(t, handle.record))
    const shown = visible && !pane.minimized && (!compact || pane.id === front)
    // Resolving frame dependencies can scan every shot. Keep that work out
    // of pointer moves and keystrokes, which only update the window itself.
    const idle = shown && !task
    const canEdit = idle && actions.canRun(t, true)
    const canMake = idle && actions.canRun(t.kind === 'image' ? t : { kind: 'shots', index: t.index })
    const canDraw = idle && t.kind !== 'image' && actions.canRun({ kind: 'frames', index: t.index })
    return { ...pane, name, asset, task, shown, canEdit, canMake, canDraw }
  })
  // Keep each editor mounted by identity. A narrow surface shows one editor,
  // while wider surfaces can scroll horizontally past the first set of columns.
  const normal = windows.filter((w) => !w.minimized)
  const columns = Math.max(1, Math.min(normal.length, Math.floor((size.width - 10) / 324)))
  const width = compact ? size.width : Math.min(640, Math.floor((size.width - 10) / columns) - 10)
  const total = compact ? size.width : Math.max(size.width, normal.length * (width + 10) + 10)
  const height = compact
    ? size.height
    : Math.max(0, Math.min(800, size.height - (size.height > 560 ? 48 : 20)))

  return (
    <section className="design-desk" aria-label="多窗口工作台" hidden={!visible}>
      {visible && (
        <div className="desk-tools">
          <div>
            <select
              aria-label="选择分集"
              value={episode}
              disabled={!p.episodes.length}
              onChange={(e) => setIndex(Number(e.target.value))}
            >
              {!p.episodes.length && <option value={0}>暂无分集</option>}
              {p.episodes.map((_, i) => (
                <option value={i} key={i}>
                  {episodeTitle(p, i)}
                </option>
              ))}
            </select>
            <button
              className="btn"
              disabled={!p.episodes.length}
              onClick={() => open({ kind: 'shots', index: episode })}
            >
              <Clapperboard /> 打开分集
            </button>
          </div>
          <div>
            <select
              aria-label="选择资产"
              value={selected || ''}
              disabled={!selected}
              onChange={(e) => setAsset(e.target.value)}
            >
              {!selected && <option value="">暂无资产</option>}
              {p.assets.map((a) => (
                <option value={a.id} key={a.id}>
                  {assetTitle(a)}
                </option>
              ))}
            </select>
            <button
              className="btn"
              disabled={!selected}
              onClick={() => selected && open({ kind: 'image', assetId: selected })}
            >
              <ImagePlus /> 打开资产
            </button>
          </div>
          <div>
            {!compact && (
              <button
                className="icon-btn"
                aria-label="并排排列"
                title="并排排列"
                onClick={() => arrange((i) => i + 1)}
              >
                <Columns2 />
              </button>
            )}
            <button className="soft" onClick={hide} title="收起全部窗口，保留草稿">
              <ArrowLeft /> 返回画布
            </button>
          </div>
        </div>
      )}
      <div className="desk-surface" ref={surface}>
        <div style={{ width: total, height: '100%', position: 'relative' }}>
          {!normal.length && (
            <div className="desk-empty">
              <PanelsTopLeft />
              <strong>多窗口工作台</strong>
              <span>在上方打开分集或资产，分别编辑和制作。</span>
              {!!windows.length && <span>点击下方窗口名可恢复草稿。</span>}
            </div>
          )}
          {windows.map((w) => (
            <DeskWindow
              key={w.id}
              {...actions}
              {...w}
              active={w.id === front}
              focusRequest={focusRequest}
              compact={compact}
              tile={compact ? 0 : 10 + normal.indexOf(w) * (width + 10)}
              bounds={{ width: total, height: size.height }}
              size={{ width, height }}
              layout={layout}
              activate={() => setFront(w.id)}
              close={(minimize) => remove(w.id, minimize)}
            />
          ))}
        </div>
      </div>
      {!!windows.length && (
        <nav className="desk-dock" aria-label="工作台窗口">
          {windows.map((w) => (
            <button key={w.id} aria-pressed={front === w.id} title={w.name} onClick={() => open(w.target)}>
              {w.task ? <i /> : w.minimized ? <Minus /> : w.asset ? <ImagePlus /> : <Clapperboard />}
              <span>{w.name}</span>
            </button>
          ))}
        </nav>
      )}
    </section>
  )
}

type WindowProps = Omit<Actions, 'canRun'> &
  Pane & {
    canEdit: boolean
    canMake: boolean
    canDraw: boolean
    focusRequest: number
    name: string
    asset?: Asset
    task?: TaskHandle
    active: boolean
    shown: boolean
    compact: boolean
    tile: number
    bounds: Bounds
    size: Bounds
    layout: number
    activate: () => void
    close: (minimize: boolean) => void
  }

const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value))

function DeskWindow({
  p,
  id,
  deskDirty,
  target,
  name,
  asset,
  task,
  active,
  shown,
  compact,
  tile,
  bounds,
  size,
  layout,
  activate,
  close,
  submit,
  save,
  canEdit,
  canMake,
  canDraw,
  focusRequest,
  connections,
}: WindowProps) {
  const box = useRef<HTMLElement>(null)
  const drag = useRef<Point | null>(null)
  const [moved, move] = useState<Point>()
  const [note, write] = useState('')
  const [selection, select] = useState('')
  // The base values belong to the first keystroke. Other windows and tasks can
  // update the underlying project while this editor is hidden.
  const [edits, change] = useState(new Map<string, DeskEdit>())
  const [warning, warn] = useState('')
  const dirty = edits.size > 0 || !!note.trim()
  // Hiding the desk or minimizing a pane leaves it mounted. Release the
  // registration only when the draft is clean or the pane actually closes.
  useLayoutEffect(() => {
    if (!dirty) return
    deskDirty(p.id, id, true)
    return () => deskDirty(p.id, id, false)
  }, [deskDirty, p.id, id, dirty])
  useLayoutEffect(() => move(undefined), [layout])
  useLayoutEffect(() => {
    if (active && shown) box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, shown, layout, tile, size.width, focusRequest])
  if (!shown) return null

  const x = compact ? 0 : clamp(moved?.x ?? tile, bounds.width - size.width)
  const y = compact ? 0 : clamp(moved?.y ?? 10, bounds.height - size.height)
  const episode = target.kind === 'image' ? undefined : p.episodes[target.index]
  const shots = episode?.shots ?? []
  const pos = Math.max(
    0,
    shots.findIndex((s) => s.id === selection),
  )
  const shot = shots[pos]
  const item = asset || shot
  const draft = item && edits.get(item.id)
  const edit: DeskEdit | undefined = item && {
    description: item.description,
    baseDescription: item.description,
    ...(shot && { shotId: shot.id, dialogue: shot.dialogue, baseDialogue: shot.dialogue }),
  }
  // Only restore fields the creator actually touched. For example, changing
  // dialogue must leave a newer description from another editor intact.
  if (edit && draft && draft.description !== draft.baseDescription) {
    edit.description = draft.description
    edit.baseDescription = draft.baseDescription
  }
  if (edit && draft && draft.dialogue !== draft.baseDialogue) {
    edit.dialogue = draft.dialogue
    edit.baseDialogue = draft.baseDialogue
  }
  const conflict =
    edit &&
    ((item.description !== edit.baseDescription && item.description !== edit.description) ||
      (shot?.dialogue !== edit.baseDialogue && shot?.dialogue !== edit.dialogue))
  const prev = background.records.find((r) => r.projectId === p.id && r.ended && matches(target, r))

  function update(next?: DeskEdit) {
    warn('')
    const copy = new Map(edits)
    if (!next || (next.description === next.baseDescription && next.dialogue === next.baseDialogue))
      copy.delete(item.id)
    else copy.set(item.id, next)
    change(copy)
  }
  function leave() {
    const message = [
      dirty ? '关闭后，此窗口的未保存修改和制作要求将丢失。' : '',
      task ? '制作会在后台继续，可到任务中心查看进度。' : '',
    ]
      .filter(Boolean)
      .join('')
    if (!message || confirm(message + '确认关闭窗口？')) close(false)
  }

  return (
    <section
      ref={box}
      className={'desk-window' + (active ? ' active' : '')}
      aria-label={name}
      style={{ ...size, left: x, top: y }}
      onPointerDownCapture={activate}
      onFocusCapture={activate}
    >
      <header
        className="desk-title"
        onPointerDown={(e) => {
          if (compact || e.button !== 0 || (e.target as Element).closest('button')) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX - x, y: e.clientY - y }
        }}
        onPointerMove={(e) => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
          move({
            x: clamp(e.clientX - drag.current.x, bounds.width - size.width),
            y: clamp(e.clientY - drag.current.y, bounds.height - size.height),
          })
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      >
        {!compact && <GripVertical />}
        <strong title={name}>{name}</strong>
        {!!edits.size && <small>{edits.size} 项未保存</small>}
        <button className="icon-btn" title="收起窗口" aria-label="收起窗口" onClick={() => close(true)}>
          <Minus />
        </button>
        <button className="icon-btn" title="关闭窗口" aria-label="关闭窗口" onClick={leave}>
          <X />
        </button>
      </header>
      <div className="desk-content">
        {asset ? (
          <>
            <small>
              {asset.episodes.length ? '第 ' + asset.episodes.join('、') + ' 集' : '全剧'} ·{' '}
              {asset.kind === 'character' ? p.portrait : p.ratio}
            </small>
            {asset.image ? (
              <img className="desk-preview" decoding="async" src={asset.image} alt={name} />
            ) : (
              <div className="desk-preview">
                <ImagePlus /> 待制作图片
              </div>
            )}
            {asset.imageOutdated && <small className="warn">描述已更改，当前图片仍为旧版。</small>}
          </>
        ) : episode ? (
          <>
            <details className="desk-script" open={!shot}>
              <summary>本集剧本 · {shots.length} 个镜头</summary>
              <p>{episode.body || '尚无正文，请先完成本集剧本。'}</p>
            </details>
            {!!shot && (
              <>
                <div className="desk-shot">
                  <button
                    className="icon-btn"
                    disabled={!pos}
                    aria-label="上一镜"
                    onClick={() => select(shots[pos - 1].id)}
                  >
                    <ChevronLeft />
                  </button>
                  <select aria-label="选择镜头" value={shot.id} onChange={(e) => select(e.target.value)}>
                    {shots.map((s, i) => (
                      <option key={s.id} value={s.id}>
                        镜头 {i + 1} · {s.scene || s.camera || '未命名'}
                        {edits.has(s.id) ? '（未保存）' : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    className="icon-btn"
                    disabled={pos + 1 >= shots.length}
                    aria-label="下一镜"
                    onClick={() => select(shots[pos + 1].id)}
                  >
                    <ChevronRight />
                  </button>
                </div>
                <small>
                  {[shot.camera, shot.characters.join('、'), shot.seconds + ' 秒']
                    .filter(Boolean)
                    .join(' · ')}
                </small>
                {(shot.firstFrame || shot.keyFrame) && (
                  <div className="desk-pair">
                    {shot.firstFrame && <img src={shot.firstFrame} decoding="async" alt="首帧" />}
                    {shot.keyFrame && <img src={shot.keyFrame} decoding="async" alt="关键帧" />}
                  </div>
                )}
                {shot.framesOutdated && <small className="warn">镜头已修改，请核对原画面。</small>}
              </>
            )}
          </>
        ) : (
          <small className="warn">项目中找不到此内容，请关闭窗口并重新选择。</small>
        )}

        {edit && (
          <>
            <label>
              {asset ? '资产描述' : '画面描述'}
              <textarea
                rows={3}
                value={edit.description}
                onChange={(e) => update({ ...edit, description: e.target.value })}
              />
            </label>
            {shot && (
              <label>
                对白
                <textarea
                  rows={2}
                  value={edit.dialogue || ''}
                  onChange={(e) => update({ ...edit, dialogue: e.target.value })}
                />
              </label>
            )}
            <div className="desk-save">
              {!!draft && (
                <button
                  className="soft"
                  onClick={() => {
                    if (confirm('放弃当前编辑，载入项目中的最新内容？')) update()
                  }}
                >
                  放弃修改
                </button>
              )}
              <button
                className="btn"
                disabled={!draft || !canEdit || !!conflict || !!shot?.pendingRun}
                onClick={() => {
                  if (save(target, edit)) update()
                  else warn('未能保存，草稿已保留。请核对最新内容。')
                }}
              >
                {asset ? '保存描述' : '保存镜头'}
              </button>
            </div>
            {conflict && (
              <small className="warn">原内容已更新，请先复制要保留的文字，再放弃修改以载入新版本。</small>
            )}
            {draft && !canEdit && <small>相关内容正在制作。可继续编辑草稿，任务结束后再保存。</small>}
            {warning && <small className="warn">{warning}</small>}
          </>
        )}
        {[...edits].map(
          ([key, old]) =>
            (old.shotId ? !shots.some((s) => s.id === key) : !asset) && (
              <details className="desk-script" key={key}>
                <summary className="warn">原内容已替换，查看未保存草稿</summary>
                <p>
                  {old.description}
                  {'\n'}
                  {old.dialogue}
                </p>
                <button
                  className="soft"
                  onClick={() => {
                    if (!confirm('确认丢弃这份旧草稿？')) return
                    const next = new Map(edits)
                    next.delete(key)
                    change(next)
                  }}
                >
                  丢弃旧草稿
                </button>
              </details>
            ),
        )}
        <label>
          制作要求
          <textarea
            rows={2}
            placeholder={asset ? '例如，保留服装纹样，改用暖色侧光' : '例如，突出人物视线和动作衔接'}
            value={note}
            onChange={(e) => write(e.target.value)}
          />
        </label>
        {!task && prev && <small className={prev.state === 'failed' ? 'warn' : ''}>{prev.detail}</small>}
      </div>
      <footer className="desk-actions">
        {task ? (
          <>
            <div className="desk-running">
              <small role="status">
                {task.record.state === 'queued' ? '排队中 · ' : ''}
                {task.record.detail}
              </small>
              <button className="btn" disabled={task.signal.aborted} onClick={() => task.stop()}>
                {task.signal.aborted ? '停止中' : '停止'}
              </button>
            </div>
            <progress aria-label="制作进度" max={100} value={task.record.percent} />
          </>
        ) : (
          (episode || asset) && (
            <DeskSubmit
              {...{ p, target, connections, name, asset, canMake, canDraw }}
              dirty={!!edits.size}
              start={(t) => submit(t, note.trim())}
            />
          )
        )}
      </footer>
    </section>
  )
}

function DeskSubmit({
  p,
  target,
  name,
  asset,
  connections,
  dirty,
  canMake,
  canDraw,
  start,
}: Pick<WindowProps, 'p' | 'target' | 'name' | 'asset' | 'connections' | 'canMake' | 'canDraw'> & {
  dirty: boolean
  start: (target: DeskTarget) => void
}) {
  const image = mediaAgent(p, 'image')
  const service = mediaSummary(image, 'image', connections)
  const local = image.provider === 'comfyui' || image.provider === 'demo'
  const reason = dirty ? '请先保存或放弃未保存的修改。' : ''
  if (target.kind === 'image') {
    const locked = !canMake
    const ready = mediaReady(image, 'image', connections)
    function makeAsset() {
      const notice = [
        name + ' · ' + service,
        asset?.image && '成功后会替换当前图片。',
        !local && '将发送图片提示词和所需参考图，可能消耗额度或产生费用。',
        '确认制作这张资产？',
      ].filter(Boolean)
      if ((local && !asset?.image) || confirm(notice.join('\n'))) start(target)
    }
    return (
      <>
        <small>
          {reason ||
            (locked ? '相关内容正在制作，完成后可提交。' : ready ? service : '请在助手分工中检查图片服务。')}
        </small>
        <button className="primary" disabled={dirty || locked || !ready} onClick={makeAsset}>
          制作这张资产
        </button>
      </>
    )
  }

  const { index } = target
  const episode = p.episodes[index]
  const shots = episode.shots
  const pending = shots.some((s) => s.pendingRun)
  const provider = p.agents.director
  const director = [labels[provider], p.agentOptions?.director?.model].filter(Boolean).join(' · ')
  const directorReady =
    canUse(provider, connections) && !invalidOptions(provider, p.agentOptions?.director, connections)
  const frames = storyboardService(p, connections)
  const missing = shots.reduce((n, s) => n + Number(!s.firstFrame) + Number(!s.keyFrame), 0)
  const needsText = !written(p) ? '请先完成全剧正文' : !p.assets.length ? '请先分析剧本并生成资产清单' : ''
  const splitLocked = !canMake
  const framesLocked = !canDraw

  function split() {
    const notice = [
      name + ' · ' + director,
      shots.length && '将替换本集已有的 ' + shots.length + ' 个镜头，原镜头的画面、视频和配音也会被移除。',
      provider !== 'demo' && '将发送本集剧本、制作要求及相关项目内容，可能消耗额度或产生费用。',
      '本次只拆分镜，不生成图片。确认继续？',
    ].filter(Boolean)
    if ((!shots.length && provider === 'demo') || confirm(notice.join('\n'))) start({ kind: 'shots', index })
  }
  function draw() {
    const notice =
      name + ' · 仅补缺失的 ' + missing + ' 张画面，已有画面和视频会保留。\n' + frames.notice + '\n确认继续？'
    if (frames.local || confirm(notice)) start({ kind: 'frames', index })
  }
  const status = reason || (pending ? '本集有待找回的镜头，请先处理原任务。' : '')
  return (
    <>
      <small>
        {status || (
          <>
            {needsText ||
              (splitLocked ? '分镜任务被占用' : !directorReady ? '请检查分镜导演设置' : '分镜 · ' + director)}
            {!!shots.length &&
              (missing
                ? framesLocked
                  ? '　素材使用中，稍后补帧'
                  : frames.ready
                    ? '　缺 ' + missing + ' 张 · ' + frames.label
                    : '　请先配置图片服务'
                : '　画面已齐')}
          </>
        )}
      </small>
      <div className="desk-buttons">
        <button
          className={shots.length ? 'btn' : 'primary'}
          disabled={dirty || splitLocked || pending || !!needsText || !directorReady}
          onClick={split}
        >
          拆分镜
        </button>
        {!!shots.length && (
          <button
            className="primary"
            disabled={dirty || framesLocked || pending || !missing || !frames.ready}
            onClick={draw}
          >
            补首帧和关键帧
          </button>
        )}
      </div>
    </>
  )
}
