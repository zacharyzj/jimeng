import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Box,
  ChevronLeft,
  Clapperboard,
  Download,
  Eye,
  Film,
  ImagePlus,
  MapPin,
  Mic,
  Maximize2,
  MessageSquareText,
  NotebookText,
  Pencil,
  Play,
  Plus,
  ScanSearch,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  Video,
  X,
} from 'lucide-react'
import type { Asset, Project, Shot } from './types.ts'
import type { Connections } from './api.ts'
import { formatTimecode, shotAudioCueInfo } from './audioVideo.ts'
import { background } from './background.ts'
import { exportEpisode } from './cutExport.ts'
import { videoContext } from './shotDesign.ts'
import { readReference } from './importFiles.ts'
import { download, episodeTargetSeconds, labels as providerLabels } from './project.ts'
import { Modal, useMediaUrl } from './ui.tsx'
import { applyShotDraft } from './shotDraft.ts'
import { ShotAudit } from './ShotAudit.tsx'
import { SubtitleOverlay } from './SubtitleOverlay.tsx'
import { clipDuration } from './subtitles.ts'
import { CharacterVoiceDialog } from './CharacterVoiceDialog.tsx'
import { characterVoice, voiceLabel } from './characterVoice.ts'
import { WanSoundPanel } from './WanSoundPanel.tsx'
import { ShotFrame, WanEndFrame } from './ShotFrame.tsx'
import { frameId } from './firstFrameReview.ts'
import { clipLabel, videoStats } from './videoPlan.ts'
import { StoryImages, type FrameScope } from './StoryboardImages.tsx'
import { isPreview } from './videoSource.ts'
import {
  mediaReady,
  mediaSummary,
  samplingLabel,
  shotTier,
  shotVideoAgent,
  supportsLightX2V,
  wan14Model,
  h3Model,
  wanSoundModel,
} from './media.ts'
import { inImageScope } from './imagePlan.ts'
import type { BatchOptions } from './ImageBatch.tsx'
import { playable, postSummary, startAt } from './sound.ts'
import { changeTake } from './localTake.ts'
import { TakeDetails } from './TakeDetails.tsx'
import { activeAmbience } from './shotAmbience.ts'
import './production.css'
import './shotTier.css'

type Props = {
  p: Project
  visible: boolean
  exporting?: number
  focusShot?: number
  onSound: (panel: 'sound' | 'post', index: number, shotId: string) => void
  connections?: Connections
  openAgents: () => void
  tab: 'assets' | 'shots' | 'edit'
  index: number
  setIndex: (i: number) => void
  selected: number
  select: (i: number) => void
  discussAsset: (id: string) => void
  assetId?: string
  assetView: BatchOptions
  setAssetView: (value: BatchOptions) => void
  activeAssets: string[]
  openBatch: () => void
  openVideoBatch: () => void
  openFrames: (scope: FrameScope) => void
  syncFrames: boolean
  canDraw: boolean
  update: (patch: Partial<Project>) => void
  busy: boolean
  run: (action: 'image' | 'shots' | 'video', id?: string) => void
  notify: (message: string) => void
}

const kinds = { character: '角色', scene: '场景', prop: '道具' }
const labels = { all: '全部', ...kinds }
const icons = { character: UserRound, scene: MapPin, prop: Box }
const num = (i: number) => String(i + 1).padStart(2, '0')
const tierNames = { standard: '常规', premium: '精品' }
const seconds = (shots: Shot[]) => +startAt(shots, shots.length).toFixed(2)
const title = (a: Asset) => [a.name, a.variant].filter(Boolean).join(' · ')
const blankAsset = (kind: Asset['kind']): Asset => ({
  id: crypto.randomUUID(),
  kind,
  name: '',
  variant: '',
  description: '',
  episodes: [],
})

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="pr-empty">
      <Clapperboard size={34} />
      {children}
    </div>
  )
}

function AssetLibrary({
  p,
  run,
  update,
  busy,
  notify,
  discussAsset,
  assetId,
  assetView,
  setAssetView,
  activeAssets,
  openBatch,
  setIndex,
}: Props) {
  const [kind, filter] = useState<keyof typeof labels>('all')
  const [query, search] = useState('')
  const [draft, edit] = useState<Asset>()
  const [view, inspect] = useState<Asset>()
  const [voiceName, setVoiceName] = useState<string>()
  const [loading, setLoading] = useState(false)
  const { scope } = assetView
  const scoped = p.assets.filter((a) => inImageScope(a, scope))
  const names = [...new Set(p.assets.filter((a) => a.kind === 'character').map((a) => a.name))]
  const value =
    scope.kind === 'episode' ? String(scope.episode) : scope.kind === 'character' ? 'c:' + scope.name : 'all'
  function switchView(id: string) {
    if (id !== 'all' && !id.startsWith('c:')) setIndex(Number(id) - 1)
    setAssetView({
      scope:
        id === 'all'
          ? { kind: 'all' }
          : id.startsWith('c:')
            ? { kind: 'character', name: id.slice(2) }
            : { kind: 'episode', episode: Number(id) },
      mode: 'single',
      extras: true,
    })
  }
  const visible = scoped.filter(
    (a) => (kind === 'all' || kind === a.kind) && title(a).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const counted = kind === 'all' ? scoped : scoped.filter((a) => a.kind === kind)
  useEffect(() => {
    filter(assetView.mode === 'sample' || !assetView.extras ? 'character' : 'all')
    search('')
  }, [assetView])
  const exists = draft && p.assets.some((a) => a.id === draft.id)

  async function upload(a: Asset, file?: File) {
    if (!file) return
    if (!/\.(png|jpe?g|webp)$/i.test(file.name) || file.size > 20 * 1024 * 1024)
      return notify('请选择 20 MB 以内的 PNG、JPG 或 WebP 图片')
    if (a.image && !confirm('上传将替换当前图片，继续吗？')) return
    setLoading(true)
    try {
      const { data } = await readReference(file)
      const im = new Image()
      im.src = data
      await im.decode()
      update({
        assets: p.assets.map((item) =>
          item.id === a.id ? { ...item, image: data, imageOutdated: false } : item,
        ),
      })
    } catch {
      notify('图片无法读取，请换一张再试')
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <div className="pr-head">
        <div>
          <h2>制作资产库</h2>
          <small>
            {kind !== 'all' && kinds[kind]}已配图 {counted.filter((a) => a.image).length} / {counted.length}　
            {p.portrait}
          </small>
        </div>
        <div className="pr-row">
          {(names.length > 0 || Object.keys(p.characterVoices ?? {}).length > 0) && (
            <button
              className="pr-btn"
              disabled={busy || loading}
              onClick={() =>
                setVoiceName(
                  scope.kind === 'character'
                    ? scope.name
                    : (names[0] ?? Object.keys(p.characterVoices ?? {})[0]),
                )
              }
            >
              <AudioLines />
              角色音色
            </button>
          )}
          <button
            className="pr-btn"
            disabled={busy || loading}
            onClick={() => edit(blankAsset(kind === 'all' ? 'character' : kind))}
          >
            <Plus />
            添加资产
          </button>
          <button
            className="pr-btn pr-main"
            disabled={busy || loading || !p.assets.length}
            onClick={openBatch}
          >
            <Sparkles />
            批量生图
          </button>
        </div>
      </div>
      <div className="pr-head">
        <select
          className="ib-view"
          disabled={loading}
          aria-label="资产查看范围"
          value={value}
          onChange={(e) => switchView(e.target.value)}
        >
          <option value="all">全剧资产</option>
          <optgroup label="按集查看">
            {p.episodes.map((ep, i) => (
              <option key={i} value={i + 1}>
                第 {i + 1} 集 · {ep.title}
              </option>
            ))}
          </optgroup>
          {!!names.length && (
            <optgroup label="按角色查看">
              {names.map((n) => (
                <option key={n} value={'c:' + n}>
                  {n}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <div className="pr-filter">
          {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
            <button key={k} aria-pressed={kind === k} onClick={() => filter(k)}>
              {labels[k]} <span>{scoped.filter((a) => k === 'all' || a.kind === k).length}</span>
            </button>
          ))}
        </div>
        <label className="pr-search">
          <Search />
          <input placeholder="搜索资产" value={query} onChange={(e) => search(e.target.value)} />
        </label>
      </div>
      {!visible.length && (
        <Empty>
          {!p.assets.length ? '完成剧本分析后，在这里确认角色造型、场景和道具。' : '没有符合条件的资产'}
        </Empty>
      )}
      <div className="pr-grid">
        {visible.map((a) => {
          const Icon = icons[a.kind]
          const voice = a.kind === 'character' ? characterVoice(p, a.name) : undefined
          return (
            <article className={'pr-card' + (assetId === a.id ? ' discussing' : '')} key={a.id}>
              <div className="pr-row">
                <Icon />
                <strong title={title(a)}>{title(a)}</strong>
                <button
                  className="pr-icon"
                  disabled={busy || loading}
                  title="与美术讨论"
                  aria-label="与美术讨论"
                  onClick={() => discussAsset(a.id)}
                >
                  <MessageSquareText />
                </button>
                <button
                  className="pr-icon"
                  disabled={busy || loading}
                  title="编辑资产"
                  onClick={() => edit(a)}
                >
                  <Pencil />
                </button>
              </div>
              <div className="cv-meta">
                <small>
                  {kinds[a.kind]}　{a.episodes.length ? `第 ${a.episodes.join('、')} 集` : '全剧'}
                </small>
                {a.kind === 'character' && (
                  <button
                    className="cv-link"
                    aria-label={a.name + ' · ' + (voice ? voiceLabel(voice) : '绑定音色')}
                    title={voice ? voiceLabel(voice) : '绑定音色'}
                    disabled={busy || loading || !a.name.trim()}
                    onClick={() => setVoiceName(a.name)}
                  >
                    <AudioLines />
                    <span>{voice ? voiceLabel(voice) : '绑定音色'}</span>
                  </button>
                )}
              </div>
              {activeAssets.includes(a.id) && !a.image ? (
                <div className="pr-art pr-placeholder ib-active">
                  <Sparkles size={24} />
                  正在制作
                </div>
              ) : a.image ? (
                <button className="pr-art" title="查看大图" onClick={() => inspect(a)}>
                  <img src={a.image} alt={title(a)} loading="lazy" />
                  <Maximize2 />
                </button>
              ) : (
                <div className="pr-art pr-placeholder">
                  <ImagePlus size={28} />
                  待补齐{kinds[a.kind]}图
                </div>
              )}
              <p title={a.description}>{a.description || '暂未填写描述'}</p>
              {a.imageOutdated && <small className="warn">描述已变更，当前图片仍为旧版。</small>}
              <div className="pr-row">
                <label className="pr-btn" title="上传本地图片">
                  <Upload />
                  上传
                  <input
                    type="file"
                    aria-label={`上传${title(a)}图片`}
                    disabled={busy || loading}
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      void upload(a, e.target.files?.[0])
                      e.target.value = ''
                    }}
                  />
                </label>
                {a.kind === 'character' && (
                  <button
                    className="pr-icon"
                    disabled={busy || loading}
                    title="添加角色造型"
                    onClick={() => edit({ ...a, id: crypto.randomUUID(), image: undefined, variant: '' })}
                  >
                    <Plus />
                  </button>
                )}
                <button
                  className="pr-btn pr-end"
                  disabled={busy || loading}
                  onClick={() => {
                    if (!a.image || confirm('生成成功后会替换当前图片，继续吗？')) run('image', a.id)
                  }}
                >
                  <Sparkles />
                  {a.image ? '重新生成' : '生成图片'}
                </button>
              </div>
            </article>
          )
        })}
      </div>
      {voiceName && (
        <CharacterVoiceDialog
          project={p}
          initialName={voiceName}
          close={() => setVoiceName(undefined)}
          update={update}
          busy={busy || loading}
        />
      )}
      {view && (
        <Modal title={title(view)} wide close={() => inspect(undefined)}>
          <img className="pr-large" src={view.image} alt={title(view)} />
          <p className="pr-description">{view.description}</p>
          <a className="pr-btn" href={view.image} download={title(view)}>
            <Download />
            下载图片
          </a>
        </Modal>
      )}
      {draft && (
        <Modal title={exists ? '编辑资产' : '添加资产'} close={() => edit(undefined)}>
          <form
            className="pr-form"
            onSubmit={(e) => {
              e.preventDefault()
              const asset = { ...draft, name: draft.name.trim(), variant: draft.variant.trim() }
              if (asset.image && p.assets.find((a) => a.id === asset.id)?.description !== asset.description)
                asset.imageOutdated = true
              update({
                assets: exists ? p.assets.map((a) => (a.id === asset.id ? asset : a)) : [...p.assets, asset],
              })
              if (kind !== 'all') filter(asset.kind)
              if (!inImageScope(asset, scope)) switchView('all')
              search('')
              edit(undefined)
            }}
          >
            <div className="pr-fields">
              <label>
                类型
                <select
                  value={draft.kind}
                  onChange={(e) => edit({ ...draft, kind: e.target.value as Asset['kind'] })}
                >
                  {Object.entries(kinds).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                名称
                <input
                  required
                  value={draft.name}
                  onChange={(e) => edit({ ...draft, name: e.target.value })}
                />
              </label>
            </div>
            <label>
              造型 / 状态
              <input
                placeholder="例如　雨夜 · 深色风衣"
                value={draft.variant}
                onChange={(e) => edit({ ...draft, variant: e.target.value })}
              />
            </label>
            <label>
              形象描述
              <textarea
                rows={4}
                value={draft.description}
                onChange={(e) => edit({ ...draft, description: e.target.value })}
              />
            </label>
            <label>
              出场集数　<small>留空应用于全剧</small>
            </label>
            <div className="pr-filter">
              {p.episodes.map((ep, i) => {
                const selected = draft.episodes.includes(i + 1)
                return (
                  <button
                    type="button"
                    key={i}
                    title={ep.title}
                    aria-pressed={selected}
                    onClick={() =>
                      edit({
                        ...draft,
                        episodes: selected
                          ? draft.episodes.filter((n) => n !== i + 1)
                          : [...draft.episodes, i + 1].sort((a, b) => a - b),
                      })
                    }
                  >
                    {num(i)}
                  </button>
                )
              })}
            </div>
            <div className="pr-row">
              {exists && (
                <button
                  className="pr-btn"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (!confirm(`删除资产「${title(draft)}」及其图片？`)) return
                    update({ assets: p.assets.filter((a) => a.id !== draft.id) })
                    if (scope.kind === 'character' && scoped.length === 1) switchView('all')
                    edit(undefined)
                  }}
                >
                  <Trash2 />
                  删除
                </button>
              )}
              <button className="pr-btn pr-main pr-end" disabled={busy || !draft.name.trim()}>
                保存资产
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}

function EpisodeCards({
  p,
  busy,
  run,
  open,
  setIndex,
  openVideoBatch,
  openFrames,
  update,
  syncFrames,
  canDraw,
}: Props & { open: () => void }) {
  const total = p.episodes.reduce((sum, e) => sum + e.shots.length, 0)
  return (
    <>
      <div className="pr-head">
        <div>
          <h2>分镜</h2>
          <small>
            共 {p.episodes.length} 集，{total} 个镜头
          </small>
        </div>
        <div className="pr-row">
          <label
            className="pr-row"
            title={canDraw ? '使用当前图片 Agent，每个镜头两张' : '请先在助手分工中配置图片生成服务'}
          >
            <input
              type="checkbox"
              disabled={busy || !canDraw}
              checked={syncFrames}
              onChange={(e) => update({ storyFrames: e.target.checked })}
            />
            同步生成首帧和关键帧
          </label>
          {!!total && (
            <button
              className="pr-btn"
              disabled={busy}
              onClick={() => openFrames({ episodes: p.episodes.map((_, i) => i) })}
            >
              补齐全部画面
            </button>
          )}
          <button className="pr-btn pr-main" disabled={busy || !total} onClick={openVideoBatch}>
            <Video />
            批量生成视频
          </button>
        </div>
      </div>
      <div className="pr-grid">
        {p.episodes.map((ep, i) => {
          const stats = videoStats(ep.shots)
          const premium = ep.shots.filter((shot) => shotTier(shot) === 'premium').length
          const cast = new Set(ep.shots.flatMap((s) => s.characters)).size
          const scenes = new Set(ep.shots.map((s) => s.scene).filter(Boolean)).size
          return (
            <article className="pr-card pr-episode" key={i}>
              <small>
                第 {i + 1} 集{premium > 0 && <span className="tier-count">精品 {premium} 镜</span>}
              </small>
              <h3>{ep.title}</h3>
              <div className="pr-row">
                <UserRound />
                角色 {cast}　<MapPin />
                场景 {scenes}　<Clapperboard />
                镜头 {ep.shots.length}
              </div>
              {!!ep.shots.length && (
                <small>
                  首帧 {ep.shots.filter((s) => s.firstFrame).length} / {ep.shots.length} · 关键帧{' '}
                  {ep.shots.filter((s) => s.keyFrame).length} / {ep.shots.length}
                </small>
              )}
              <div className="pr-row">
                {ep.shots.length > 0 ? (
                  <>
                    <small>
                      正式视频 {stats.finished} · 离线预演 {stats.previews} · 待生成 {stats.missing}　
                      {seconds(ep.shots)} 秒
                      {(p.audioPlan ? Math.round(p.audioPlan.duration) : episodeTargetSeconds(p.episodeMinutes))
                        ? ' / 目标 ' +
                          (p.audioPlan
                            ? Math.round(p.audioPlan.duration)
                            : episodeTargetSeconds(p.episodeMinutes)) +
                          ' 秒'
                        : ''}
                    </small>
                    <button
                      className="pr-btn pr-end"
                      onClick={() => {
                        setIndex(i)
                        open()
                      }}
                    >
                      {busy ? <Eye /> : <Pencil />}
                      {busy ? '查看分镜' : '编辑分镜'}
                    </button>
                  </>
                ) : (
                  <>
                    <small>{ep.body.trim() ? '待分镜' : '待完成正文'}</small>
                    <button
                      className="pr-btn pr-main pr-end"
                      disabled={busy || !ep.body.trim()}
                      onClick={() => {
                        setIndex(i)
                        run('shots', String(i))
                      }}
                    >
                      <Sparkles />
                      生成分镜
                    </button>
                  </>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </>
  )
}

function ShotForm({
  shot,
  current,
  adding,
  locked,
  close,
  save,
}: {
  shot: Shot
  current?: Shot
  adding?: boolean
  locked: boolean
  close: () => void
  save: (s: Shot) => void
}) {
  const [draft, write] = useState(shot)
  const [characters, cast] = useState(shot.characters.join('、'))
  const [error, setError] = useState('')
  return (
    <Modal title={adding ? '添加镜头' : '编辑镜头'} close={close}>
      <form
        className="pr-form"
        onChange={() => setError('')}
        onSubmit={(e) => {
          e.preventDefault()
          if (locked || !current) return
          const edited = {
            ...draft,
            characters: characters
              .split(/[,，、]/)
              .map((name) => name.trim())
              .filter(Boolean),
          }
          try {
            const next = applyShotDraft(shot, edited, current)
            if (!adding && next === current) return close()
            save(next)
          } catch (err) {
            setError(err instanceof Error ? err.message : '保存失败，请重试。')
          }
        }}
      >
        <div className="pr-fields">
          <label>
            场景
            <input
              required
              value={draft.scene}
              onChange={(e) => write({ ...draft, scene: e.target.value })}
            />
          </label>
          <label>
            角色
            <input placeholder="用顿号分隔" value={characters} onChange={(e) => cast(e.target.value)} />
          </label>
        </div>
        <div className="pr-fields">
          <label>
            景别与运镜
            <input
              required
              value={draft.camera}
              onChange={(e) => write({ ...draft, camera: e.target.value })}
            />
          </label>
          <label>
            时长（秒）
            <input
              type="number"
              required
              min={3}
              max={15}
              value={draft.seconds || ''}
              onChange={(e) => write({ ...draft, seconds: Number(e.target.value) })}
            />
          </label>
        </div>
        <label>
          画面与动作
          <textarea
            required
            rows={4}
            value={draft.description}
            onChange={(e) => write({ ...draft, description: e.target.value })}
          />
        </label>
        <label>
          预期效果与衔接
          <textarea
            rows={2}
            maxLength={400}
            placeholder="例如，绳身变细，1.6 秒断裂并响一声，两端弹出画面，接驯鹿冲出。"
            value={draft.expectation ?? ''}
            onChange={(e) => write({ ...draft, expectation: e.target.value })}
          />
        </label>
        <div className="pr-fields">
          <label>
            转场设计
            <input
              maxLength={120}
              placeholder="例如：踩重拍硬切 / 瞳孔匹配剪辑"
              value={draft.transition ?? ''}
              onChange={(e) => write({ ...draft, transition: e.target.value })}
            />
          </label>
          <label>
            踩点节奏
            <input
              maxLength={240}
              placeholder="例如：1.2 秒重鼓转身，2.8 秒切光推进"
              value={draft.beatCue ?? ''}
              onChange={(e) => write({ ...draft, beatCue: e.target.value })}
            />
          </label>
        </div>
        <label>
          对白 / 声音
          <textarea
            rows={2}
            value={draft.dialogue}
            onChange={(e) => write({ ...draft, dialogue: e.target.value })}
          />
        </label>
        <div className="pr-fields">
          <label>
            语气、重音与停顿
            <textarea
              rows={2}
              maxLength={280}
              placeholder="先惊后急，重读“断”，短停后连喊两声。"
              value={draft.voiceDirection ?? ''}
              onChange={(e) => write({ ...draft, voiceDirection: e.target.value })}
            />
          </label>
          <label>
            音调
            <select
              aria-label="音调"
              value={draft.intonation ?? '自然'}
              onChange={(e) => write({ ...draft, intonation: e.target.value })}
            >
              {['自然', '上扬', '下落', '先扬后落', '先降后扬'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
        </div>
        {current?.dubbing && <small>修改表演要求后，可在配音面板选择「应用到现有配音」。</small>}
        {locked && <small>制作期间会保留草稿，任务结束后即可保存。</small>}
        {!current && <small className="warn">原镜头已不存在，请复制草稿后关闭。</small>}
        {error && (
          <small role="alert" className="warn">
            {error}
          </small>
        )}
        <div className="pr-row">
          <button
            className="pr-btn pr-main pr-end"
            disabled={
              locked || !current || !draft.scene.trim() || !draft.description.trim() || !draft.camera.trim()
            }
          >
            保存镜头
          </button>
        </div>
        {shot.videoPrompt && (draft.camera !== shot.camera || draft.description !== shot.description) && (
          <small className="warn">修改画面或运镜后将使用新分镜，替换原视频返工提示词。</small>
        )}
      </form>
    </Modal>
  )
}

function FrameReview({ shot }: { shot: Shot }) {
  const { frameReview: report, firstFrame } = shot
  const id = useMemo(() => firstFrame && frameId(firstFrame), [firstFrame])
  if (!report) return null
  const otherFrame = !id || report.frameId !== id
  const stale = shot.framesOutdated || otherFrame
  const verdict = { pass: '通过', reject: '未通过', skip: '已跳过' }[report.verdict]
  return (
    <details className="pr-frame-review">
      <summary className={stale || report.verdict !== 'pass' ? 'pr-warnings' : ''}>
        首帧检查 · {stale ? (report.verdict === 'reject' ? '候选帧未通过' : '历史记录') : verdict}
        {report.attempts > 0 && ' · 重构 ' + report.attempts + ' 次'}
      </summary>
      {stale && (
        <div>
          上次检查{verdict}。{otherFrame ? '检查对象与当前保存的首帧不同。' : '分镜画面已标记为待核对。'}
        </div>
      )}
      <div>
        {report.provider === 'demo' ? '本机规则' : providerLabels[report.provider]}
        {report.faces > 0 && ' · 检出 ' + report.faces + ' 张人脸'} · {report.summary}
      </div>
      {report.measurements && <div>{report.measurements}</div>}
      {report.issues.map((issue, i) => (
        <div key={i} className="pr-warnings">
          {issue}
        </div>
      ))}
      {report.suggestion && <div>调整建议 · {report.suggestion}</div>}
    </details>
  )
}

function QualityReport({ quality }: { quality: NonNullable<Shot['quality']> }) {
  const { width, height, duration, samples, faceSamples, warnings, review } = quality
  return (
    <>
      <section>
        <h3>本地抽帧检查</h3>
        <div className="pr-metrics">
          {width > 0 && height > 0 && (
            <span>
              {width} × {height}
            </span>
          )}
          {duration > 0 && <span>{duration.toFixed(2)} 秒</span>}
          <span>抽取 {samples} 帧</span>
          {samples > 0 && (
            <span>{faceSamples ? '可分析人脸 ' + faceSamples + ' 帧' : '无可分析的人脸样本'}</span>
          )}
        </div>
        {warnings.length ? (
          <ul className="pr-warnings">
            {warnings.map((warning, i) => (
              <li key={i}>{warning}</li>
            ))}
          </ul>
        ) : (
          <p>{samples ? '本次抽帧未发现明显异常。' : '未完成抽帧，请回看原视频。'}</p>
        )}
      </section>
      {review && (
        <section>
          <h3>导演看图复核 · {providerLabels[review.provider]}</h3>
          <p>{review.summary}</p>
          {!!review.issues.length && (
            <ul className="pr-warnings">
              {review.issues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          )}
          {review.suggestion && (
            <p className="pr-suggestion">
              <strong>返工建议</strong>
              {review.suggestion}
            </p>
          )}
        </section>
      )}
      <small>{quality.limitation || '抽帧无法保证人脸始终一致或脚步自然，请回看原视频。'}</small>
    </>
  )
}

function ShotRecords({ shot, label, pause }: { shot: Shot; label: string; pause: () => void }) {
  const [view, show] = useState<'quality' | 'direction'>()
  const { quality, direction } = shot
  if (!quality && !direction) return null
  const open = (kind: 'quality' | 'direction') => {
    pause()
    show(kind)
  }
  return (
    <>
      <div className="pr-row pr-records">
        {quality && (
          <button className="pr-btn" onClick={() => open('quality')}>
            <ScanSearch
              className={quality.warnings.length || quality.review?.issues.length ? 'pr-warnings' : ''}
            />
            视频质检
          </button>
        )}
        {direction && (
          <button className="pr-btn" onClick={() => open('direction')}>
            <NotebookText />
            查看导演提示词
          </button>
        )}
      </div>
      {view === 'quality' && quality && (
        <Modal title="视频质检" close={() => show(undefined)}>
          <div className="pr-report">
            <small>
              {label}
              {shot.videoOutdated && ' · 镜头已修改，报告对应旧片'}
              {(shot.synced || shot.processed) && ' · 仅检查了后期处理前的原片'}
            </small>
            <QualityReport quality={quality} />
          </div>
        </Modal>
      )}
      {view === 'direction' && direction && (
        <Modal title="上次导演提示词" close={() => show(undefined)}>
          <div className="pr-report">
            <small>
              {label} · {providerLabels[direction.provider]}
            </small>
            <section>
              <h3>首帧构图</h3>
              <p>{direction.frame}</p>
            </section>
            <section>
              <h3>动作与运镜</h3>
              <p>{direction.motion}</p>
              {shot.videoWanCue && (
                <>
                  <h3>本机 Wan 追加的对白节奏</h3>
                  <p>{shot.videoWanCue}</p>
                </>
              )}
            </section>
            <small>
              这是上次生成时的导演方案。{shot.videoPrompt && '当前返工要求请查看「视频返工提示词」。'}
            </small>
          </div>
        </Modal>
      )}
    </>
  )
}

function Studio(props: Props & { back: () => void }) {
  const { p, tab, index, setIndex, run, update, busy, visible, exporting, back } = props
  const { selected, select } = props
  const [draft, edit] = useState<{ shot: Shot; adding?: boolean }>()
  const [playing, play] = useState(false)
  const [frame, openFrame] = useState(false)
  const [soundControl, editSoundControl] = useState(false)
  const [ending, openEnding] = useState(false)
  const clip = useRef<HTMLVideoElement>(null)
  const current = useRef<HTMLButtonElement>(null)
  const cutting = tab === 'edit'
  const shots = p.episodes[index].shots
  const subtitles = p.episodes[index].subtitles
  const pos = Math.min(selected, shots.length - 1)
  const shot = shots[pos]
  const video = shot && playable(shot)
  const videoUrl = useMediaUrl(video)
  // The calibrated MP4 has a synchronized preview track. Starting another
  // player for the same take can put the voice several frames behind.
  const embedded = !!video && shot?.timing?.video === video && shot.timing.embeddedSpeech
  const speechUrl = useMediaUrl(embedded ? undefined : shot?.dubbing?.audio)
  const ambience = activeAmbience(p.episodes[index], pos)
  const ambienceUrl = useMediaUrl(ambience?.audio)
  const music = p.episodes[index].music
  const musicUrl = useMediaUrl(music?.audio)
  const offset = startAt(shots, pos)
  useEffect(() => {
    const v = clip.current
    if (!v) return
    v.muted = !!speechUrl || !!(shot?.videoS2V?.speech && !embedded) || !!music?.primary
    const speech = speechUrl ? new Audio(speechUrl) : null
    const environment = ambienceUrl ? new Audio(ambienceUrl) : null
    if (environment) environment.volume = ambience?.volume ?? 1
    const backing = musicUrl ? new Audio(musicUrl) : null
    if (backing) {
      backing.loop = !music?.primary
      backing.volume = music?.volume ?? (music?.primary ? 1 : 0.2)
    }
    const tracks = [speech, environment, backing].filter((a): a is HTMLAudioElement => !!a)
    const pause = () => tracks.forEach((a) => a.pause())
    const sync = (tolerance: number) => {
      for (const a of tracks) {
        a.playbackRate = v.playbackRate
        if (!Number.isFinite(a.duration) || a.duration <= 0) continue
        const target =
          a === backing
            ? a.loop
              ? (offset + v.currentTime) % a.duration
              : Math.min(a.duration, offset + v.currentTime)
            : Math.min(a.duration, v.currentTime)
        if (Math.abs(target - a.currentTime) > tolerance) a.currentTime = target
      }
    }
    const align = () => sync(0.012)
    const correctDrift = () => {
      if (!v.paused && !v.seeking && !v.ended) sync(0.035)
    }
    const resume = () => {
      align()
      if (v.paused || v.ended) return
      for (const a of tracks) {
        const position = a === backing ? offset + v.currentTime : v.currentTime
        if (a.loop || !a.duration || position < a.duration) void a.play().catch(() => {})
      }
    }
    for (const a of tracks) {
      a.preload = 'auto'
      a.addEventListener('loadedmetadata', align)
    }
    v.addEventListener('timeupdate', correctDrift)
    v.addEventListener('ratechange', align)
    v.addEventListener('playing', resume)
    v.addEventListener('seeked', resume)
    for (const evt of ['pause', 'waiting', 'seeking', 'ended']) v.addEventListener(evt, pause)
    if (!v.paused) resume()
    return () => {
      pause()
      for (const a of tracks) a.removeEventListener('loadedmetadata', align)
      v.removeEventListener('timeupdate', correctDrift)
      v.removeEventListener('ratechange', align)
      v.removeEventListener('playing', resume)
      v.removeEventListener('seeked', resume)
      for (const evt of ['pause', 'waiting', 'seeking', 'ended']) v.removeEventListener(evt, pause)
    }
  }, [
    videoUrl,
    shot?.videoS2V?.speech,
    embedded,
    speechUrl,
    musicUrl,
    music?.volume,
    music?.primary,
    ambienceUrl,
    ambience?.volume,
    offset,
  ])
  const { finished, previews, missing } = videoStats(shots)
  const ready = finished + previews
  const nextClip = (after: number) => shots.findIndex((s, i) => i > after && !!s.video)
  const agent = shotVideoAgent(p, shot)
  const { provider, model } = agent
  const s2v = agent.provider === 'comfyui' && model === wanSoundModel.id
  const a14b = supportsLightX2V(agent)
  const fast = agent.lightx2v
  const defaultFast = a14b && shot && shotVideoAgent(p, { ...shot, lightx2v: undefined }).lightx2v
  const tier = shot && shotTier(shot)
  const demo = provider === 'demo'
  const locked = busy || exporting !== undefined
  const name = `${p.title}-第${index + 1}集`
  const assets = shot ? videoContext(p, shot, index, '').designs : []
  const save = (newShots: Shot[]) =>
    update({ episodes: p.episodes.map((e, i) => (i === index ? { ...e, shots: newShots } : e)) })

  useEffect(() => {
    const item = current.current
    const strip = item?.parentElement
    if (!strip || !item) return
    const left = item.getBoundingClientRect().left - strip.getBoundingClientRect().left
    if (left < 0 || left + item.clientWidth > strip.clientWidth)
      strip.scrollBy({ left: left + (item.clientWidth - strip.clientWidth) / 2 })
  }, [pos])
  useEffect(() => {
    if (!visible) {
      clip.current?.pause()
      play(false)
    } else if (playing && videoUrl) clip.current?.play().catch(() => play(false))
  }, [visible, playing, videoUrl, shot?.id])
  function choose(i: number) {
    play(false)
    select(i)
  }
  function openPanel(panel: 'sound' | 'post') {
    play(false)
    clip.current?.pause()
    props.onSound(panel, index, shot.id)
  }
  function move(step: number) {
    const list = shots.slice()
    list.splice(pos, 1)
    list.splice(pos + step, 0, shot)
    save(list)
    choose(pos + step)
  }
  function downloadEpisode(onlyShot?: number) {
    clip.current?.pause()
    play(false)
    // Keep the submitted episode and shot fixed while the editor navigates elsewhere.
    return background.run(
      p.id,
      {
        kind: 'export',
        title: onlyShot === undefined ? '导出本集' : '导出本镜',
        episode: index + 1,
        shotId: onlyShot === undefined ? undefined : shots[onlyShot].id,
      },
      async (task) => {
        const blob = await exportEpisode(
          p,
          p.episodes[index],
          task.signal,
          (percent) => task.progress('正在合并画面与声音', percent),
          onlyShot,
        )
        task.signal.throwIfAborted()
        const url = URL.createObjectURL(blob)
        const title = onlyShot === undefined ? name : name + '-镜头' + num(onlyShot)
        download(url, title + (blob.type.includes('webm') ? '.webm' : '.mp4'))
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
      },
    )
  }
  return (
    <>
      <div className="pr-head">
        <div className="pr-row">
          {!cutting && (
            <button className="pr-icon" title="返回分镜列表" onClick={back}>
              <ChevronLeft />
            </button>
          )}
          <h2>{cutting ? '剪辑' : '分镜详情'}</h2>
          {!cutting && shot && (
            <button
              className="pr-btn"
              disabled={locked}
              onClick={() => props.openFrames({ episodes: [index] })}
            >
              补齐本集画面
            </button>
          )}
          <button
            className="pr-btn"
            disabled={locked}
            onClick={() => {
              play(false)
              clip.current?.pause()
              props.openVideoBatch()
            }}
          >
            <Video />
            批量生成视频
          </button>
          {shot && (
            <>
              <button className="pr-btn" disabled={locked} onClick={() => openPanel('sound')}>
                <Mic />
                配音与配乐
              </button>
              <button className="pr-btn" disabled={locked} onClick={() => openPanel('post')}>
                <SlidersHorizontal />
                后期处理
              </button>
            </>
          )}
          <select aria-label="选择分集" value={index} onChange={(e) => setIndex(Number(e.target.value))}>
            {p.episodes.map((ep, i) => (
              <option key={i} value={i}>
                第 {i + 1} 集 · {ep.title}
              </option>
            ))}
          </select>
        </div>
        {shot &&
          (cutting || exporting !== undefined) &&
          (exporting !== undefined ? (
            <button className="pr-btn" onClick={() => background.stop(p.id)}>
              <X />
              取消导出 {exporting}%
            </button>
          ) : (
            <button
              className="pr-btn pr-main"
              title={
                ready < shots.length
                  ? '请先生成全部镜头视频'
                  : previews
                    ? '本集包含 ' + previews + ' 个离线预演'
                    : '按当前顺序合并视频'
              }
              disabled={busy || ready < shots.length}
              onClick={() => void downloadEpisode()}
            >
              <Download />
              导出本集
            </button>
          ))}
      </div>
      {!shot ? (
        <Empty>本集暂无镜头，请先在分镜页生成分镜。</Empty>
      ) : (
        <>
          <div className={cutting ? 'pr-cut' : 'pr-details'}>
            {!cutting && (
              <div className="pr-script">
                <div className="pr-row">
                  <h3>镜头 {num(pos)}</h3>
                  <button className="pr-btn pr-end" disabled={locked} onClick={() => edit({ shot })}>
                    <Pencil />
                    编辑镜头
                  </button>
                  <button
                    className="pr-icon"
                    disabled={locked || shots.length === 1}
                    title="删除镜头"
                    onClick={() => {
                      if (confirm(`删除镜头 ${num(pos)}${shot.video ? ' 及其视频' : ''}？`))
                        save(shots.filter((s) => s.id !== shot.id))
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
                {assets.length > 0 && (
                  <div className="pr-cast">
                    {assets.map((a) => (
                      <span key={a.id} title={title(a)}>
                        {a.image && <img src={a.image} alt="" />}
                        {title(a)}
                      </span>
                    ))}
                  </div>
                )}
                <dl>
                  <dt>场景</dt>
                  <dd>{shot.scene}</dd>
                  <dt>角色</dt>
                  <dd>{shot.characters.join('、') || '无'}</dd>
                  <dt>运镜</dt>
                  <dd>
                    {shot.camera}　{+clipDuration(shot).toFixed(2)} 秒
                  </dd>
                </dl>
                <div className="pr-sampling pr-tier">
                  <label>
                    本镜等级
                    <select
                      aria-label="本镜等级"
                      value={shot.tierOverride ?? 'inherit'}
                      disabled={locked}
                      onChange={(event) => {
                        const mode = event.target.value
                        const tierOverride = mode === 'premium' || mode === 'standard' ? mode : undefined
                        save(shots.map((s) => (s.id === shot.id ? { ...s, tierOverride } : s)))
                      }}
                    >
                      <option value="inherit">跟随导演 · {tierNames[shot.directorTier ?? 'standard']}</option>
                      <option value="standard">常规</option>
                      <option value="premium">精品</option>
                    </select>
                  </label>
                  <button className="pr-btn" disabled={locked} type="button" onClick={props.openAgents}>
                    <SlidersHorizontal />
                    分级设置
                  </button>
                  <small>
                    {shot.directorTier
                      ? '导演建议' +
                        tierNames[shot.directorTier] +
                        (shot.tierReason ? ' · ' + shot.tierReason : '')
                      : '当前分镜未分级，默认按常规生成。'}
                  </small>
                  <small className="tier-model">
                    下次生成 · {tierNames[tier]}
                    {tier === 'premium' && !p.mediaAgents?.premiumVideo && '（共用常规设置）'}
                    {' · ' + mediaSummary(agent, 'video', props.connections)}
                    {props.connections && !mediaReady(agent, 'video', props.connections) && (
                      <span className="warn"> · 当前设置不可用，请检查接入和分辨率。</span>
                    )}
                    {(provider === 'customVideo' || provider === 'gemini') && (
                      <span className="warn"> · 可能收费</span>
                    )}
                  </small>
                </div>
                {a14b && (
                  <div className="pr-sampling">
                    <label>
                      本镜采样模式
                      <select
                        aria-label="本镜采样模式"
                        value={
                          shot.lightx2v === undefined ? 'inherit' : shot.lightx2v ? 'lightx2v' : 'standard'
                        }
                        disabled={locked}
                        onChange={(event) => {
                          const mode = event.target.value
                          const lightx2v = mode === 'inherit' ? undefined : mode === 'lightx2v'
                          save(shots.map((s) => (s.id === shot.id ? { ...s, lightx2v } : s)))
                        }}
                      >
                        <option value="inherit">跟随项目 · {samplingLabel(defaultFast !== false)}</option>
                        <option value="lightx2v">{samplingLabel(true)}</option>
                        <option value="standard">{samplingLabel(false)}</option>
                      </select>
                    </label>
                    <small>
                      仅对本镜下次生成生效。
                      {shot.video && '点击「重新生成」重拍本镜，成功后再替换原片。'}
                    </small>
                  </div>
                )}
                <small>画面与动作</small>
                <p>{shot.description}</p>
                {shot.expectation && (
                  <>
                    <small>预期效果与衔接</small>
                    <p>{shot.expectation}</p>
                  </>
                )}
                {(shot.transition || shot.beatCue) && (
                  <>
                    <small>转场与踩点</small>
                    <p>{[shot.transition && '转场：' + shot.transition, shot.beatCue].filter(Boolean).join(' · ')}</p>
                  </>
                )}
                {p.audioPlan &&
                  (() => {
                    const info = shotAudioCueInfo(p.audioPlan, offset, shot.seconds)
                    return (
                      <>
                        <small>
                          音频对齐 · {formatTimecode(offset)}–{formatTimecode(offset + shot.seconds)}
                          {info.section ? ' · ' + info.section.label : ''}
                        </small>
                        <p>
                          {info.hits.length
                            ? '踩点：' +
                              info.hits
                                .map(
                                  (h) =>
                                    `+${h.offset}s${h.kind === 'drop' ? '（爆发）' : h.kind === 'downbeat' ? '（重拍）' : ''}`,
                                )
                                .join('、')
                            : '本镜无强重拍，可保持平滑运镜'}
                          {info.lyrics.length ? ' · 歌词：' + info.lyrics.join(' / ') : ''}
                        </p>
                      </>
                    )
                  })()}
                {(shot.voiceDirection || shot.intonation) && (
                  <>
                    <small>语气与音调</small>
                    <p>{[shot.voiceDirection, shot.intonation].filter(Boolean).join(' · ')}</p>
                  </>
                )}
                <small>对白 / 声音</small>
                <p>{shot.dialogue || '无'}</p>
                <ShotAudit project={p} episode={p.episodes[index]} index={pos} />
                <StoryImages shot={shot} />
                {shot.frameReview && <FrameReview key={shot.id} shot={shot} />}
                {shot.framesOutdated && <small className="warn">分镜或参考图有变化，请核对现有画面。</small>}
                <div className="pr-row">
                  <button
                    className="pr-btn"
                    disabled={locked}
                    onClick={() => props.openFrames({ episodes: [index], id: shot.id })}
                  >
                    {shot.firstFrame && shot.keyFrame ? '重画本镜画面' : '补齐本镜画面'}
                  </button>
                  <button className="pr-btn" disabled={locked} onClick={() => openFrame(true)}>
                    <ImagePlus />
                    {shot.firstFrame ? '更换首帧' : '设置首帧'}
                  </button>
                  {s2v && (
                    <button className="pr-btn" disabled={locked} onClick={() => editSoundControl(true)}>
                      <SlidersHorizontal />
                      音频与骨骼控制
                    </button>
                  )}
                  {a14b && (
                    <button className="pr-btn" disabled={locked} onClick={() => openEnding(true)}>
                      {shot.wanEndFrame ? '已指定尾帧 · 更换' : '指定尾帧'}
                    </button>
                  )}
                  {provider === 'customVideo' && (
                    <small className="pr-frame-note">图生视频使用已保存的首帧。文生视频不发送图片。</small>
                  )}
                  {provider === 'comfyui' && (
                    <small className="pr-frame-note">
                      {shot.firstFrame
                        ? shot.autoFrameKey
                          ? '首帧由 FLUX.2 Klein 合成'
                          : shot.storyFirst
                            ? '使用分镜首帧'
                            : '使用指定首帧'
                        : model === h3Model.id
                          ? 'MiniMax H3 需要首帧。请使用分镜首帧、上传图片，或由 FLUX.2 Klein 合成。'
                          : model === wan14Model.id
                            ? 'A14B 仅支持图生视频。未指定首帧时由 FLUX.2 Klein 合成，缺少模型时请上传首帧。'
                            : '生成时由 FLUX.2 Klein 合成首帧，再交给 Wan 生成视频'}
                    </small>
                  )}
                </div>
              </div>
            )}
            <div className="pr-player">
              {shot.video && (
                <small className={'pr-origin' + (isPreview(shot) ? ' pr-offline' : '')}>
                  {clipLabel(shot)}
                  {shot.videoSource === 'comfyui' &&
                    typeof shot.videoLightx2v === 'boolean' &&
                    ' · A14B · ' + samplingLabel(shot.videoLightx2v)}
                  {shot.videoS2V &&
                    ' · S2V' +
                      (shot.videoS2V.speech ? ' · 对白驱动' : '') +
                      (shot.videoS2V.pose ? ' · 骨骼' : '') +
                      (shot.videoS2V.motion ? ' · 前镜接续' : '')}
                  {shot.videoWanEnd && ' · 首尾帧'}
                  {shot.videoWanCue && ' · 已参考对白节奏'}
                  {isPreview(shot) && ' · 仅用于检查分镜节奏'}
                  {shot.processed && ' · ' + postSummary(shot.processed)}
                  {ambience && ' · 环境音'}
                </small>
              )}
              {shot.ambience && !ambience && (
                <small className="warn">环境音已过期，已静音。请到「配音与配乐」重新生成。</small>
              )}
              <TakeDetails shot={shot} locked={locked} save={(s) => save(changeTake(shots, pos, s))} />
              {shot.videoOutdated && (
                <small className="warn">镜头已修改。当前仍为旧片，请核对视频、配音和口型。</small>
              )}
              {shot.videoPrompt && (
                <details className="retake-prompt">
                  <summary>视频返工提示词</summary>
                  <p>{shot.videoPrompt}</p>
                  <button
                    className="pr-btn"
                    disabled={locked}
                    onClick={() =>
                      save(
                        shots.map((s) =>
                          s.id === shot.id ? { ...s, videoPrompt: undefined, videoOutdated: !!s.video } : s,
                        ),
                      )
                    }
                  >
                    恢复分镜提示词
                  </button>
                </details>
              )}
              {shot.video ? (
                <div key={shot.id} style={{ position: 'relative', width: '100%', lineHeight: 0 }}>
                  <video
                    controls
                    playsInline
                    ref={clip}
                    src={videoUrl}
                    onEnded={() => {
                      if (!visible || !playing) return
                      const next = nextClip(pos)
                      if (next >= 0) select(next)
                      else play(false)
                    }}
                  />
                  {subtitles?.enabled && (
                    <SubtitleOverlay player={clip} shot={shot} settings={subtitles} ratio={p.ratio} />
                  )}
                </div>
              ) : (
                <div className="pr-missing">
                  <Film size={34} />
                  尚未生成镜头视频
                </div>
              )}
              <div className="pr-row" style={{ flexWrap: 'wrap', justifyContent: 'center' }}>
                {video && (
                  <a
                    className="pr-icon"
                    title="下载此镜头"
                    download={`${name}-镜头${num(pos)}.${video.type.includes('webm') ? 'webm' : 'mp4'}`}
                    href={videoUrl}
                  >
                    <Download />
                  </a>
                )}
                {video && subtitles?.enabled && (
                  <button
                    className="pr-btn"
                    disabled={locked}
                    title="合成字幕、配音、环境音和配乐"
                    onClick={() => void downloadEpisode(pos)}
                  >
                    导出本镜
                  </button>
                )}
                {a14b && (!cutting || !shot.video) && (
                  <small>本次 · {fast ? '加速 4 步' : '标准 20 步'}</small>
                )}
                {cutting && ready > 0 && (
                  <button
                    className="pr-btn"
                    onClick={() => {
                      if (playing) {
                        clip.current?.pause()
                        play(false)
                      } else {
                        if (clip.current) clip.current.currentTime = 0
                        select(nextClip(-1))
                        play(true)
                      }
                    }}
                  >
                    <Play />
                    {playing ? '停止连播' : missing ? '连播已生成镜头' : '从头连播'}
                  </button>
                )}
                {(!cutting || !shot.video) && (
                  <button
                    className="pr-btn pr-main"
                    disabled={locked || (demo && !!shot.video && !isPreview(shot))}
                    onClick={() => run('video', shot.id)}
                  >
                    <Video />
                    {demo
                      ? shot.video
                        ? isPreview(shot)
                          ? '重新预演'
                          : '已保留正式视频'
                        : '生成预演'
                      : isPreview(shot)
                        ? '替换为 AI 视频'
                        : shot.video
                          ? '重新生成'
                          : '生成视频'}
                  </button>
                )}
              </div>
              <ShotRecords
                key={'records-' + shot.id}
                shot={shot}
                label={'第 ' + (index + 1) + ' 集 · 镜头 ' + num(pos)}
                pause={() => {
                  play(false)
                  clip.current?.pause()
                }}
              />
            </div>
          </div>
          <div className="pr-head">
            <div>
              <h3>
                {cutting ? '剪辑顺序' : '镜头列表'}　
                <small>
                  {shots.length} 个镜头 · {seconds(shots)} 秒
                  {(p.audioPlan ? Math.round(p.audioPlan.duration) : episodeTargetSeconds(p.episodeMinutes))
                    ? ' / 目标 ' +
                      (p.audioPlan
                        ? Math.round(p.audioPlan.duration)
                        : episodeTargetSeconds(p.episodeMinutes)) +
                      ' 秒'
                    : ''}
                </small>
              </h3>
              <small>
                {exporting !== undefined
                  ? '正在后台导出，可切换页签，请保持工作室窗口可见'
                  : `正式视频 ${finished} / ${shots.length} · 离线预演 ${previews} · 待生成 ${missing}`}
                {cutting && previews > 0 && <span className="pr-offline">　导出将包含预演</span>}
              </small>
            </div>
            {cutting ? (
              <div className="pr-row">
                <button className="pr-btn" disabled={locked || pos === 0} onClick={() => move(-1)}>
                  <ArrowLeft />
                  前移
                </button>
                <button
                  className="pr-btn"
                  disabled={locked || pos + 1 === shots.length}
                  onClick={() => move(1)}
                >
                  后移
                  <ArrowRight />
                </button>
              </div>
            ) : (
              <button
                className="pr-btn"
                disabled={locked}
                onClick={() =>
                  edit({
                    adding: true,
                    shot: {
                      id: crypto.randomUUID(),
                      scene: shot.scene,
                      characters: shot.characters,
                      seconds: shot.seconds,
                      camera: shot.camera,
                      description: '',
                      dialogue: '',
                    },
                  })
                }
              >
                <Plus />
                添加镜头
              </button>
            )}
          </div>
          <div className="pr-strip">
            {shots.map((s, i) => {
              const itemAgent = shotVideoAgent(p, s)
              const itemTier = shotTier(s)
              const background = p.assets.find(
                (a) => a.kind === 'scene' && a.image && s.scene.includes(a.name),
              )
              return (
                <button
                  key={s.id}
                  ref={pos === i ? current : null}
                  aria-pressed={pos === i}
                  title={s.description}
                  onClick={() => choose(i)}
                >
                  <div>
                    {(s.firstFrame || background?.image) && (
                      <img alt="" loading="lazy" src={s.firstFrame || background?.image} />
                    )}
                    {s.video ? <Play fill="currentColor" /> : <Clapperboard />}
                    {isPreview(s) && <em className="pr-preview-mark">预演</em>}
                    <em
                      className={'pr-tier-mark ' + itemTier}
                      title={[s.tierOverride ? '手动指定' : '跟随导演', s.tierReason]
                        .filter(Boolean)
                        .join(' · ')}
                    >
                      {tierNames[itemTier]}
                    </em>
                    {supportsLightX2V(itemAgent) && (
                      <em className="pr-sampling-mark">{itemAgent.lightx2v ? '加速 4 步' : '标准 20 步'}</em>
                    )}
                    <span>{+clipDuration(s).toFixed(2)}s</span>
                  </div>
                  <strong>
                    {num(i)}　{s.scene}
                  </strong>
                </button>
              )
            })}
          </div>
          {soundControl && s2v && (
            <WanSoundPanel
              shot={shot}
              prev={shots[pos - 1]}
              ratio={p.ratio}
              close={() => editSoundControl(false)}
              save={(result) => {
                save(shots.map((s) => (s.id === shot.id ? result : s)))
                editSoundControl(false)
              }}
            />
          )}
          {ending && a14b && (
            <WanEndFrame
              shot={shot}
              next={shots[pos + 1]}
              close={() => openEnding(false)}
              save={(wanEndFrame) => {
                save(shots.map((s) => (s.id === shot.id ? { ...s, wanEndFrame } : s)))
                openEnding(false)
              }}
            />
          )}
          {frame && (
            <ShotFrame
              p={p}
              shot={shot}
              close={() => openFrame(false)}
              save={(firstFrame) => {
                save(
                  shots.map((s) =>
                    s.id === shot.id
                      ? {
                          ...s,
                          firstFrame,
                          frameReview: undefined,
                          autoFrameKey: undefined,
                          storyFirst: undefined,
                          framesOutdated: !!s.keyFrame,
                          videoOutdated: !!s.video,
                        }
                      : s,
                  ),
                )
                openFrame(false)
              }}
            />
          )}
          {draft && (
            <ShotForm
              shot={draft.shot}
              current={draft.adding ? draft.shot : shots.find((s) => s.id === draft.shot.id)}
              adding={draft.adding}
              locked={locked}
              close={() => edit(undefined)}
              save={(s) => {
                if (!draft.adding) save(shots.map((item) => (item.id === s.id ? s : item)))
                else {
                  save([...shots, s])
                  choose(shots.length)
                }
                edit(undefined)
              }}
            />
          )}
        </>
      )}
    </>
  )
}

export function Production(props: Props) {
  const [details, show] = useState(false)
  const { p, tab, index, focusShot } = props
  useEffect(() => {
    if (focusShot && tab === 'shots') show(true)
  }, [focusShot])
  return (
    <section className="pr">
      {tab === 'assets' ? (
        <AssetLibrary {...props} />
      ) : !p.episodes[index] ? (
        <Empty>请先完成剧本创作。</Empty>
      ) : tab === 'shots' && !details ? (
        <EpisodeCards {...props} open={() => show(true)} />
      ) : (
        <Studio {...props} key={`${tab}-${index}`} back={() => show(false)} />
      )}
    </section>
  )
}
