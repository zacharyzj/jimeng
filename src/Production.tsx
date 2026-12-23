import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  Box,
  ChevronLeft,
  Clapperboard,
  Download,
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
import { exportCut } from './preview.ts'
import { videoContext } from './shotDesign.ts'
import { readReference } from './importFiles.ts'
import { download, labels as providerLabels } from './project.ts'
import { Modal, useMediaUrl } from './ui.tsx'
import { SoundPanel } from './SoundPanel.tsx'
import { ShotAudit } from './ShotAudit.tsx'
import { SubtitleOverlay } from './SubtitleOverlay.tsx'
import { CharacterVoiceDialog } from './CharacterVoiceDialog.tsx'
import { characterVoice, voiceLabel } from './characterVoice.ts'
import { ShotFrame } from './ShotFrame.tsx'
import { clipLabel, videoStats } from './videoPlan.ts'
import { StoryImages, type FrameScope } from './StoryboardImages.tsx'
import { isPreview } from './videoSource.ts'
import { mediaAgent, samplingLabel, supportsLightX2V, wanAcceleration, wan14Model } from './media.ts'
import { inImageScope } from './imagePlan.ts'
import type { BatchOptions } from './ImageBatch.tsx'
import { playable, postSummary, startAt } from './sound.ts'
import { activeAmbience } from './shotAmbience.ts'
import './production.css'

type Props = {
  p: Project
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
const seconds = (shots: Shot[]) => shots.reduce((sum, s) => sum + s.seconds, 0)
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
          disabled={busy || loading}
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
          const cast = new Set(ep.shots.flatMap((s) => s.characters)).size
          const scenes = new Set(ep.shots.map((s) => s.scene).filter(Boolean)).size
          return (
            <article className="pr-card pr-episode" key={i}>
              <small>第 {i + 1} 集</small>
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
                    </small>
                    <button
                      className="pr-btn pr-end"
                      disabled={busy}
                      onClick={() => {
                        setIndex(i)
                        open()
                      }}
                    >
                      <Pencil />
                      编辑分镜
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
  exists,
  close,
  save,
}: {
  shot: Shot
  exists: boolean
  close: () => void
  save: (s: Shot) => void
}) {
  const [draft, write] = useState(shot)
  const [characters, cast] = useState(shot.characters.join('、'))
  return (
    <Modal title={exists ? '编辑镜头' : '添加镜头'} close={close}>
      <form
        className="pr-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (exists && draft === shot && characters === shot.characters.join('、')) return close()
          if (shot.video && !confirm('修改镜头会移除当前视频，请先下载需要保留的素材。继续修改吗？')) return
          save({
            ...draft,
            characters: characters
              .split(/[,，、]/)
              .map((n) => n.trim())
              .filter(Boolean),
            video: undefined,
            videoSource: undefined,
            framesOutdated: !!(shot.storyFirst || shot.keyFrame),
            videoOutdated: undefined,
            direction: undefined,
            draftDirection: undefined,
            quality: undefined,
            audit: undefined,
            videoPrompt:
              shot.camera === draft.camera && shot.description === draft.description
                ? draft.videoPrompt
                : undefined,
            synced: undefined,
            lipSync: undefined,
            mouth: undefined,
            processed: undefined,
            dubbing: shot.dialogue === draft.dialogue ? shot.dubbing : undefined,
          })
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
          对白 / 声音
          <textarea
            rows={2}
            value={draft.dialogue}
            onChange={(e) => write({ ...draft, dialogue: e.target.value })}
          />
        </label>
        <div className="pr-row">
          <button
            className="pr-btn pr-main pr-end"
            disabled={!draft.scene.trim() || !draft.description.trim() || !draft.camera.trim()}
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
  const { p, tab, index, setIndex, run, update, busy, notify, back } = props
  const { selected, select } = props
  const [draft, edit] = useState<Shot>()
  const [playing, play] = useState(false)
  const [sound, openSound] = useState<'sound' | 'post'>()
  const [frame, openFrame] = useState(false)
  const [progress, setProgress] = useState<number>()
  const stop = useRef<AbortController>(null)
  const clip = useRef<HTMLVideoElement>(null)
  const current = useRef<HTMLButtonElement>(null)
  const cutting = tab === 'edit'
  const shots = p.episodes[index].shots
  const subtitles = p.episodes[index].subtitles
  const pos = Math.min(selected, shots.length - 1)
  const shot = shots[pos]
  const video = shot && playable(shot)
  const videoUrl = useMediaUrl(video)
  const speechUrl = useMediaUrl(shot?.dubbing?.audio)
  const ambience = activeAmbience(p.episodes[index], pos)
  const ambienceUrl = useMediaUrl(ambience?.audio)
  const music = p.episodes[index].music
  const musicUrl = useMediaUrl(music?.audio)
  const offset = startAt(shots, pos)
  useEffect(() => {
    const v = clip.current
    if (!v) return
    v.muted = !!speechUrl
    const speech = speechUrl ? new Audio(speechUrl) : null
    const environment = ambienceUrl ? new Audio(ambienceUrl) : null
    if (environment) environment.volume = ambience?.volume ?? 1
    const backing = musicUrl ? new Audio(musicUrl) : null
    if (backing) {
      backing.loop = true
      backing.volume = music?.volume ?? 0.2
    }
    const tracks = [speech, environment, backing].filter((a): a is HTMLAudioElement => !!a)
    const pause = () => tracks.forEach((a) => a.pause())
    const align = () => {
      for (const a of tracks) {
        a.playbackRate = v.playbackRate
        if (Number.isFinite(a.duration) && a.duration > 0)
          a.currentTime = a.loop ? (offset + v.currentTime) % a.duration : Math.min(a.duration, v.currentTime)
      }
    }
    const resume = () => {
      align()
      if (v.paused || v.ended) return
      for (const a of tracks)
        if (a.loop || !a.duration || v.currentTime < a.duration) void a.play().catch(() => {})
    }
    for (const a of tracks) a.addEventListener('loadedmetadata', align)
    v.addEventListener('ratechange', align)
    v.addEventListener('playing', resume)
    v.addEventListener('seeked', resume)
    for (const evt of ['pause', 'waiting', 'seeking', 'ended']) v.addEventListener(evt, pause)
    if (!v.paused) resume()
    return () => {
      pause()
      for (const a of tracks) a.removeEventListener('loadedmetadata', align)
      v.removeEventListener('ratechange', align)
      v.removeEventListener('playing', resume)
      v.removeEventListener('seeked', resume)
      for (const evt of ['pause', 'waiting', 'seeking', 'ended']) v.removeEventListener(evt, pause)
    }
  }, [videoUrl, speechUrl, musicUrl, music?.volume, ambienceUrl, ambience?.volume, offset])
  const { finished, previews, missing } = videoStats(shots)
  const ready = finished + previews
  const agent = mediaAgent(p, 'video')
  const { provider, model } = agent
  const a14b = supportsLightX2V(agent)
  const fast = wanAcceleration(agent, 'video', shot).lightx2v
  const demo = provider === 'demo'
  const exporting = progress !== undefined
  const locked = busy || exporting
  const name = `${p.title}-第${index + 1}集`
  const assets = shot ? videoContext(p, shot, index, '').designs : []
  const save = (newShots: Shot[]) =>
    update({ episodes: p.episodes.map((e, i) => (i === index ? { ...e, shots: newShots } : e)) })

  useEffect(() => () => stop.current?.abort(), [])
  useEffect(() => {
    const item = current.current
    const strip = item?.parentElement
    if (!strip || !item) return
    const left = item.getBoundingClientRect().left - strip.getBoundingClientRect().left
    if (left < 0 || left + item.clientWidth > strip.clientWidth)
      strip.scrollBy({ left: left + (item.clientWidth - strip.clientWidth) / 2 })
  }, [pos])
  useEffect(() => {
    if (playing && videoUrl) clip.current?.play().catch(() => play(false))
  }, [playing, videoUrl, shot?.id])
  function choose(i: number) {
    play(false)
    select(i)
  }
  function openPanel(panel: 'sound' | 'post') {
    play(false)
    clip.current?.pause()
    openSound(panel)
  }
  function move(step: number) {
    const list = shots.slice()
    list.splice(pos, 1)
    list.splice(pos + step, 0, shot)
    save(list)
    choose(pos + step)
  }
  async function downloadEpisode(onlyShot?: number) {
    const controller = new AbortController()
    stop.current = controller
    clip.current?.pause()
    play(false)
    setProgress(0)
    try {
      const blob = await exportCut(p.episodes[index], p.ratio, controller.signal, setProgress, onlyShot)
      const url = URL.createObjectURL(blob)
      const title = onlyShot === undefined ? name : name + '-镜头' + num(onlyShot)
      download(url, title + (blob.type.includes('webm') ? '.webm' : '.mp4'))
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (err) {
      if (!controller.signal.aborted) notify(err instanceof Error ? err.message : '导出失败')
    } finally {
      setProgress(undefined)
    }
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
          <select
            aria-label="选择分集"
            value={index}
            disabled={locked}
            onChange={(e) => setIndex(Number(e.target.value))}
          >
            {p.episodes.map((ep, i) => (
              <option key={i} value={i}>
                第 {i + 1} 集 · {ep.title}
              </option>
            ))}
          </select>
        </div>
        {shot &&
          (cutting || exporting) &&
          (exporting ? (
            <button className="pr-btn" onClick={() => stop.current?.abort()}>
              <X />
              取消导出 {progress}%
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
                  <button className="pr-btn pr-end" disabled={locked} onClick={() => edit(shot)}>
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
                    {shot.camera}　{shot.seconds} 秒
                  </dd>
                </dl>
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
                        <option value="inherit">跟随项目 · {samplingLabel(agent.lightx2v !== false)}</option>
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
                <small>对白 / 声音</small>
                <p>{shot.dialogue || '无'}</p>
                <ShotAudit episode={p.episodes[index]} index={pos} />
                <StoryImages shot={shot} />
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
                  {isPreview(shot) && ' · 仅用于检查分镜节奏'}
                  {shot.processed && ' · ' + postSummary(shot.processed)}
                  {ambience && ' · 环境音'}
                </small>
              )}
              {shot.ambience && !ambience && (
                <small className="warn">环境音已过期，已静音。请到「配音与配乐」重新生成。</small>
              )}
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
                      if (playing && pos + 1 < shots.length) select(pos + 1)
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
                {cutting && shot.video ? (
                  <button
                    className="pr-btn"
                    disabled={locked || ready < shots.length}
                    onClick={() => {
                      if (playing) {
                        clip.current?.pause()
                        play(false)
                      } else {
                        if (clip.current) clip.current.currentTime = 0
                        select(0)
                        play(true)
                      }
                    }}
                  >
                    <Play />
                    {playing ? '停止连播' : '从头连播'}
                  </button>
                ) : (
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
                </small>
              </h3>
              <small>
                {exporting
                  ? '正在实时合并，请保持当前页面可见'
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
                    id: crypto.randomUUID(),
                    scene: shot.scene,
                    characters: shot.characters,
                    seconds: shot.seconds,
                    camera: shot.camera,
                    description: '',
                    dialogue: '',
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
              const background = p.assets.find(
                (a) => a.kind === 'scene' && a.image && s.scene.includes(a.name),
              )
              return (
                <button
                  key={s.id}
                  ref={pos === i ? current : null}
                  disabled={exporting}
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
                    {a14b && (
                      <em className="pr-sampling-mark">
                        {wanAcceleration(agent, 'video', s).lightx2v ? '加速 4 步' : '标准 20 步'}
                      </em>
                    )}
                    <span>{s.seconds}s</span>
                  </div>
                  <strong>
                    {num(i)}　{s.scene}
                  </strong>
                </button>
              )
            })}
          </div>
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
          {sound && (
            <SoundPanel
              key={shot.id}
              project={p}
              initialPanel={sound}
              episode={p.episodes[index]}
              shot={shot}
              close={() => openSound(undefined)}
              commit={(patch) =>
                update({ episodes: p.episodes.map((e, i) => (i === index ? { ...e, ...patch } : e)) })
              }
            />
          )}
          {draft && (
            <ShotForm
              shot={draft}
              exists={draft.id === shot.id}
              close={() => edit(undefined)}
              save={(s) => {
                if (s.id === shot.id) save(shots.map((item) => (item.id === s.id ? s : item)))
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
  const { p, tab, index } = props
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
