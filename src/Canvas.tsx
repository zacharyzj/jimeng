import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { background, type TaskHandle } from './background.ts'
import type { VisitTask } from './TaskCenter.tsx'
import { useProjectSound } from './ProjectSound.tsx'
import {
  ArrowRight,
  BookOpen,
  Brain,
  ChevronRight,
  Clapperboard,
  Film,
  FolderOpen,
  History as HistoryIcon,
  LoaderCircle,
  PanelRight,
  PanelsTopLeft,
  RotateCw,
  Settings2,
  Sparkles,
  Square,
  Workflow,
  X,
} from 'lucide-react'
import { formatTimecode } from './audioVideo.ts'
import { receipt, type Receipt } from './localTake.ts'
import { previousMotion } from './wanSound.ts'
import { h3Model, wanSoundModel } from './media.ts'
import {
  episodeMinutePresets,
  episodeMinuteRange,
  episodeTargetSeconds,
  formatEpisodeMinutes,
  labels,
  parseEpisodeMinutes,
  planned,
  portraits,
  record,
  written,
} from './project.ts'
import { canUse, loginPending, message } from './api.ts'
import type { Connections } from './api.ts'
import { isTextCLI, type ChatTarget, type Project, type ReviewQueue, type Shot } from './types.ts'
import { askAgent, chatRoles, chatNames, decide, threadKey } from './chat.ts'
import { MessageHistory, ChatInput, Review } from './ChatPanel.tsx'
import { Modal, RenderTime, type WaitInfo } from './ui.tsx'
import {
  defaultTextTimeout,
  imageTimeout,
  videoTimeout,
  comfyImageTimeout,
  comfyVideoTimeout,
} from './timeouts.ts'
import { Agents, SceneOption } from './Agents.tsx'
import { MediaAgents } from './MediaAgents.tsx'
import {
  customImageLabel,
  customVideoLabel,
  defaultVideoAgent,
  mediaAgent,
  shotVideoAgent,
  usesLocalVideo,
  mediaReady,
  mediaSummary,
  supportsLightX2V,
  wanAcceleration,
  samplingLabel,
  wan14Model,
  wanLabel,
} from './media.ts'
import { VideoBatch, type VideoStart } from './VideoBatch.tsx'
import { planVideos, videoStats } from './videoPlan.ts'
import { optionSummary, invalidOptions } from './agentSettings.ts'
import { providerFor, optionsFor, steps, imageSteps } from './generate.ts'
import { ImageBatch, imageIds, scopeTitle, type BatchOptions } from './ImageBatch.tsx'
import { inImageScope, type ImageUnit } from './imagePlan.ts'
import type { Action, Step } from './generate.ts'
import { History, Memory, ScriptEditor } from './Script.tsx'
import { Production } from './Production.tsx'
import { DesignDesk, type DeskOpen, type DeskTarget, type DeskEdit } from './DesignDesk.tsx'
import { jobLocks } from './productionMerge.ts'
import { designJob, editDesign, imageGroups, performStep, slotFor } from './productionWork.ts'
import { drawStoryFrame } from './storyFrames.ts'
import {
  StoryboardImages,
  frameSteps,
  storyboardService,
  type FrameStep,
  type FrameScope,
} from './StoryboardImages.tsx'

type Tab = 'script' | 'assets' | 'shots' | 'edit'
const panels = [
  ['script', '剧本', BookOpen],
  ['assets', '制作资产库', FolderOpen],
  ['shots', '分镜', Clapperboard],
  ['edit', '剪辑', Film],
] as const
type Props = {
  p: Project
  visible: boolean
  agentBusy: boolean
  openTasks: () => void
  deskDirty: (projectId: string, paneId: string, dirty: boolean) => void
  commit: (project: Project) => Project | void
  checkpoint: (id: string) => Promise<boolean>
  notify: (text: string) => void
  configure: (section?: 'imageApi' | 'videoApi') => void
  connections?: Connections
  refresh: (value: Connections) => void
  initial: boolean
  started: () => void
  visit?: VisitTask
  visited: () => void
  saved: string
  duplicate: (p: Project) => void
}
type Request = {
  jobs: Step[]
  note: string
  warning?: string
  retake?: boolean
  batch?: BatchOptions
  preview?: boolean
}
const allImages: BatchOptions = { scope: { kind: 'all' }, mode: 'single', extras: true }

function EpisodeDurationField({
  value,
  disabled,
  onChange,
}: {
  value?: number
  disabled?: boolean
  onChange: (minutes?: number) => void
}) {
  const [draft, setDraft] = useState(value === undefined ? '' : String(value))
  useEffect(() => {
    setDraft(value === undefined ? '' : String(value))
  }, [value])
  const parsed = parseEpisodeMinutes(draft)
  return (
    <label className="row spread">
      每集目标
      <span className="row">
        <input
          type="number"
          aria-label="每集目标时长"
          min={episodeMinuteRange.min}
          max={episodeMinuteRange.max}
          step={0.5}
          placeholder="不限"
          list="canvas-episode-minutes"
          disabled={disabled}
          style={{ width: '5.5em' }}
          value={draft}
          onChange={(e) => {
            const raw = e.target.value
            setDraft(raw)
            const next = parseEpisodeMinutes(raw)
            if (next !== null) onChange(next)
          }}
          onBlur={() => {
            if (parsed === null) setDraft(value === undefined ? '' : String(value))
            else setDraft(parsed === undefined ? '' : String(parsed))
          }}
        />
        分钟
        <datalist id="canvas-episode-minutes">
          {episodeMinutePresets.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </span>
    </label>
  )
}

const limited = (text: string) => (text.length > 280 ? text.slice(0, 280) + '…' : text)
const providerLabel = (provider: ReturnType<typeof providerFor>) =>
  provider === 'comfyui'
    ? 'ComfyUI'
    : provider === 'custom'
      ? customImageLabel
      : provider === 'customVideo'
        ? customVideoLabel
        : labels[provider]

function submissionNotice(
  action: Action,
  provider: ReturnType<typeof providerFor>,
  connections?: Connections,
  imageModel?: string,
) {
  if (provider === 'customVideo') return '将使用已配置的视频 API。新提交的镜头可能产生费用。'
  if (provider === 'custom') {
    const service = connections?.media?.customImage
    if (!service?.ready) return service?.detail || '请先配置自定义图片 API。'
    return (
      '将向自定义图片 API 发送图片提示词（含风格、资产描述、补充要求和已启用的项目记忆）' +
      (service.references === true ? '和最多两张参考图（风格图、同名角色图）。' : '，不发送参考图。') +
      '可能产生费用。'
    )
  }
  if (provider === 'comfyui' && action === 'image') {
    const input =
      imageModel === 'flux-2-klein-4b'
        ? '将提示词和最多两张参考图（风格图、同名角色图）发给本机 ComfyUI。'
        : '只将提示词发给本机 ComfyUI，不发送参考图。'
    return input + '图片保存在本机，不会自动改用付费服务。'
  }
  if (provider === 'comfyui') return '本机 ComfyUI 使用分镜首帧和所选视频模型生成视频。'
  if (action === 'image' && provider === 'codex')
    return '将通过本机 Codex CLI 的 ChatGPT 登录发送图片提示词和参考图，可能消耗订阅额度。成图可能同时保存在 Codex 本机目录。'
  const pending = loginPending(provider, connections) ? '登录待验证，生成时将由本机 CLI 确认。' : ''
  if (action === 'image' && provider === 'antigravity')
    return pending + '将把提示词和所需参考图发送给 Antigravity。会消耗账号图片额度，CLI 可能自动重试。'
  const data =
    action === 'image' || action === 'video'
      ? '将把生成提示词和所需参考图发送给所选服务。'
      : isTextCLI(provider)
        ? '将通过本机 CLI 发送所需文字，不发送图片或视频。'
        : '将把本次所需的项目内容和参考素材发送给所选服务。'
  return (
    pending +
    data +
    (action === 'shots' ? '分镜完成后，导演将每 8 镜一组自动审查表情、口语、口型、背景音和动作。' : '') +
    '可能消耗订阅额度或产生费用。'
  )
}

function summary(p: Project, action: Action, i: number, n: number, demos = 0) {
  if (action === 'outline')
    return '已完成《' + p.title + '》的 ' + p.episodes.length + ' 集大纲。可以直接编辑大纲，再逐集写正文。'
  if (action === 'body')
    return (
      (n > 1 ? '已完成 ' + n + ' 集正文。' : '第 ' + (i + 1) + ' 集已写好。') +
      (written(p) ? '全剧正文齐了，可以开始分析角色、场景和道具。' : '先检查台词和剧情，再决定是否继续。')
    )
  if (action === 'analyze')
    return '已整理 ' + p.assets.length + ' 项资产。请先选定角色形象形式，确认后再出图。'
  if (action === 'image') return '已制作 ' + n + ' 张图。检查造型、场景和服饰后，可以制作分镜。'
  if (action === 'shots') return '已生成 ' + n + ' 集分镜。可以在「编辑分镜」中逐镜调整，确认后再制作视频。'
  if (demos && demos !== n) return '已制作 ' + (n - demos) + ' 个正式视频和 ' + demos + ' 个离线预演。'
  return demos > 0
    ? '已制作 ' + n + ' 个离线预演，仅用于检查分镜节奏。可切换到本机 Wan 批量替换。'
    : '已生成 ' + n + ' 个正式视频，可以在剪辑页调整顺序并导出。'
}

export function Canvas({
  p,
  visible,
  agentBusy,
  openTasks,
  deskDirty,
  commit,
  checkpoint,
  notify,
  connections,
  refresh,
  configure,
  initial,
  started,
  visit,
  visited,
  saved,
  duplicate,
}: Props) {
  const [tab, setTab] = useState<Tab>(p.cutId ? 'edit' : 'script')
  const [index, setEpisode] = useState(0)
  const [selected, select] = useState(0)
  function setIndex(i: number) {
    if (i !== index) select(0)
    setEpisode(i)
  }
  const [outline, setOutline] = useState(!p.episodes.some((e) => e.body.trim()))
  const [helper, setHelper] = useState(true)
  const [deskVisible, setDeskVisible] = useState(false)
  const [deskOpen, setDeskOpen] = useState<DeskOpen>()
  function openDesk(target: DeskOpen) {
    browse()
    setHistory(false)
    setDeskVisible(true)
    setDeskOpen(target)
  }
  const [modal, setModal] = useState<'memory' | 'agents' | 'portrait' | 'rename' | null>(null)
  const [history, setHistory] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [single, setSingle] = useState(false)
  const [assetId, setAssetId] = useState<string>()
  const [assetView, setAssetView] = useState<BatchOptions>(allImages)
  const [imageBatch, setImageBatch] = useState<BatchOptions>()
  const [videoBatch, setVideoBatch] = useState<VideoStart>()
  const [frameBatch, setFrameBatch] = useState<FrameScope>()
  const storyboard = storyboardService(p, connections)
  const [preview, showFrame] = useState<{
    image: string
    motion: string
    choose: (choice: 'use' | 'redo') => void
  }>()
  const [previewLater, deferPreview] = useState(false)
  const [sampleIds, setSampleIds] = useState<string[]>([])
  const [activeAssets, setActiveAssets] = useState<string[]>([])
  const [allShots, setAllShots] = useState(false)
  const [retaking, setRetaking] = useState(false)
  const [review, setReview] = useState<number>()
  const [pending, setPending] = useState<Request>()
  const [parallelShots, setParallelShots] = useState(false)
  const mediaAgents = { ...p.mediaAgents, image: mediaAgent(p, 'image'), video: mediaAgent(p, 'video') }
  const localVideo = usesLocalVideo(p)
  const epShots = p.episodes[index]?.shots
  const demoVideo = epShots?.length
    ? epShots.every((s) => shotVideoAgent(p, s).provider === 'demo')
    : mediaAgents.video.provider === 'demo'
  const pendingAction = pending?.jobs[0].action
  const pendingProvider = pendingAction ? providerFor(p, pendingAction) : 'demo'
  const pendingMedia = pendingAction === 'image' || pendingAction === 'video'
  const pendingModel =
    pendingAction &&
    (pendingMedia
      ? mediaSummary(mediaAgents[pendingAction], pendingAction, connections)
      : pendingProvider !== 'comfyui' &&
        pendingProvider !== 'custom' &&
        pendingProvider !== 'customVideo' &&
        optionSummary(pendingProvider, optionsFor(p, pendingAction), connections))
  const [progress, showProgress] = useState('')
  const [focusShot, focus] = useState(0)
  useSyncExternalStore(background.subscribe, () => {
    const record = background.current(p.id)?.record
    if (!record) return ''
    return (
      record.id +
      record.state +
      (record.slot ?? '') +
      (record.kind === 'export' ? (record.percent ?? 0) : '') +
      background
        .forProject(p.id)
        .map((t) => t.record.id)
        .join(',')
    )
  })
  const live = background.current(p.id)
  const status = live?.record
  const exporting = status?.kind === 'export' ? (status.percent ?? 0) : undefined
  const { onSound, soundPanel } = useProjectSound({ p, visible, update, agentBusy })
  function setProgress(text: string) {
    const task = background.current(p.id)
    if (text && task && !task.desk) task.progress(text)
    showProgress(text)
  }
  const [render, setRender] = useState<WaitInfo>()
  const textLimit = connections?.textTimeoutMinutes ?? defaultTextTimeout
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [portrait, setPortrait] = useState(p.portrait)
  const [paused, setPaused] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const current = useRef(p)
  // A task can publish its progress before React has applied the latest project
  // commit. Never replace a newer in-memory result with an older render.
  if (p.updated >= current.current.updated) current.current = p
  const busy = agentBusy || !!progress || !!live
  const canStartVideo = !agentBusy && !progress && (!live || live.desk)
  // A batch may follow its current shot until the user starts browsing or playing a clip.
  const followTask = useRef(false)
  function browse() {
    followTask.current = false
  }
  const activeRun = useRef<string | undefined>(undefined)
  const unresolved = useMemo(
    () =>
      p.episodes.flatMap((ep, index) =>
        ep.shots.flatMap((s, pos) => (s.pendingRun ? [{ index, pos, shot: s, run: s.pendingRun }] : [])),
      ),
    [p.episodes],
  )
  const [selectedRun, setSelectedRun] = useState('')
  const waitingRun = unresolved.find((s) => s.run.id === selectedRun) ?? unresolved[0]
  const [receiptStatus, setReceiptStatus] = useState<Receipt>()
  const runId = waitingRun?.run.id
  useEffect(() => {
    if (!runId || busy || !visible) return
    let active = true
    let timer = 0
    async function check(id: string) {
      const status = await receipt(id).catch((e): Receipt => ({ id, state: 'unknown', detail: message(e) }))
      if (!active) return
      setReceiptStatus(status)
      if (status.state === 'pending' || status.state === 'unknown')
        timer = window.setTimeout(() => void check(id), 8000)
    }
    void check(runId)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [runId, busy, visible])
  function stopJob() {
    live?.stop()
  }
  async function abandonRun(target: (typeof unresolved)[number]) {
    await background.run(
      p.id,
      { kind: 'receipt', title: '取消本机任务', episode: target.index + 1, shotId: target.shot.id },
      async (task) => {
        const id = target.run.id
        let next: Receipt
        try {
          next = await receipt(id, 'cancel')
        } catch (e) {
          notify('未能确认取消结果，已保留任务编号，可稍后重查。')
          throw e
        }
        task.signal.throwIfAborted()
        if (next.id !== id || !['failed', 'missing', 'cancelled'].includes(next.state)) {
          if (next.id === id) setReceiptStatus(next)
          if (next.state === 'done') {
            notify('原任务已完成，请点击“找回并复核”。')
            return '原任务已完成，保留成片待找回。'
          }
          notify('本机任务状态尚未确认，已保留任务编号。')
          throw Error('原任务状态尚未确认，请稍后重查。')
        }
        const episodes = current.current.episodes
        if (!episodes[target.index]?.shots.some((s) => s.id === target.shot.id && s.pendingRun?.id === id))
          return
        update({
          episodes: episodes.map((ep, i) =>
            i !== target.index
              ? ep
              : {
                  ...ep,
                  shots: ep.shots.map((s) => (s.id === target.shot.id ? { ...s, pendingRun: undefined } : s)),
                },
          ),
        })
        setReceiptStatus(undefined)
        notify(`已放弃第 ${target.index + 1} 集镜头 ${target.pos + 1} 原任务，可重新生成。`)
      },
    )
  }
  const next = p.episodes.findIndex((e) => !e.body.trim())
  const missing = p.assets.filter((a) => !a.image).length
  const samples = sampleIds.flatMap((id) => p.assets.filter((a) => a.id === id && a.image))
  const episode = p.episodes[index]
  const target: ChatTarget =
    tab === 'script'
      ? { kind: 'script', scope: single ? index + 1 : 'all', focus: index + 1, outline }
      : tab === 'assets'
        ? { kind: 'assets', asset: p.assets.find((a) => a.id === assetId)?.id }
        : {
            kind: tab === 'edit' || retaking ? 'video' : 'shots',
            episode: index + 1,
            shot: allShots ? undefined : episode.shots[Math.min(selected, episode.shots.length - 1)]?.id,
          }
  const thread = threadKey(target)
  const instruction = drafts[thread] ?? ''
  function setInstruction(text: string) {
    setDrafts((prev) => ({ ...prev, [thread]: text }))
  }
  function choose(value: string) {
    setPaused(false)
    if (tab === 'script') setSingle(value === 'current')
    else if (tab === 'assets') setAssetId(value === 'all' ? undefined : value)
    else {
      setAllShots(value === 'all')
      if (value !== 'all') select(episode.shots.findIndex((s) => s.id === value))
    }
  }
  function discussAsset(id: string) {
    setAssetId(id)
    setHelper(true)
    setPaused(false)
    requestAnimationFrame(() => feed.current?.parentElement?.querySelector('textarea')?.focus())
  }
  function reviewScript() {
    setSingle(false)
    setOutline(false)
    setPaused(true)
    setDrafts((prev) => ({
      ...prev,
      'script/all': prev['script/all']?.trim()
        ? prev['script/all']
        : '请逐集审阅全剧 ' +
          p.episodes.length +
          ' 集，按集号列出最值得改的地方，重点检查人物动机、剧情衔接和伏笔回收。先给建议，暂不改稿。',
    }))
    requestAnimationFrame(() => feed.current?.parentElement?.querySelector('textarea')?.focus())
  }
  const oldShots = episode.shots.length > 0 && episode.shotSource !== episode.body
  const { missing: videos, previews, finished } = useMemo(() => videoStats(episode.shots), [episode.shots])
  const missingShots = p.episodes.filter((e) => !e.shots.length).length
  const allWritten = written(p)
  const ready = planned(p)
  const feed = useRef<HTMLDivElement>(null)
  function update(patch: Partial<Project>, label?: string) {
    if (agentBusy) return notify('Agent 正在制作，请先暂停再编辑。')
    const changed = { ...current.current, ...patch }
    current.current = label ? record(changed, label) : changed
    current.current = commit(current.current) ?? current.current
  }
  function go(to: Tab) {
    setDeskVisible(false)
    setTab(to)
    setRetaking(false)
    setHistory(false)
    setPaused(false)
    setError('')
  }
  useEffect(() => {
    if (!visit || !visible) return
    visited()
    browse()
    const i = Math.max(0, Math.min((visit.episode || 1) - 1, p.episodes.length - 1))
    const pos = p.episodes[i]?.shots.findIndex((s) => s.id === visit.shotId) ?? -1
    const kind = visit.kind
    const retry = visit.review && !busy
    if (visit.desk && !(visit.review && visit.imageMode)) {
      if (kind === 'image' && visit.assetId && p.assets.some((a) => a.id === visit.assetId))
        return openDesk({ kind: 'image', assetId: visit.assetId })
      if ((kind === 'shots' || kind === 'frames') && p.episodes[i]) return openDesk({ kind, index: i })
    }
    setIndex(i)
    if (pos >= 0) select(pos)
    if (kind === 'sound' || kind === 'export' || kind === 'video' || kind === 'receipt') {
      go('edit')
      if (kind === 'sound') {
        if (visit === status) live?.reveal?.()
        else if (!busy && pos >= 0) onSound(visit.panel ?? 'sound', i, p.episodes[i].shots[pos].id)
      }
      if (retry && kind === 'video' && pos >= 0) {
        const s = p.episodes[i].shots[pos]
        if (s.pendingRun) setSelectedRun(s.pendingRun.id)
        else if (visit.batch && visit.remaining?.length)
          setVideoBatch({ index: i, reviewIds: visit.remaining })
        else setVideoBatch({ index: i, id: s.id })
      }
    } else if (kind === 'image' || kind === 'analyze') {
      go('assets')
      setAssetView({ ...allImages })
      setAssetId(visit.assetId)
      if (retry && kind === 'image' && p.assets.length) {
        if (visit.remaining?.length) {
          const chosen = new Set(visit.remaining)
          setImageBatch({
            ...allImages,
            mode: visit.imageMode ?? 'single',
            omitted: p.assets.filter((a) => !chosen.has(a.id)).map((a) => a.id),
          })
        } else if (visit.assetId) {
          const jobs = steps(p, 'image', i, visit.assetId)
          if (jobs.length)
            setPending({ jobs, note: '', warning: '请核对当前造型与模型。确认生成后，新图将替换原图。' })
          else notify('原资产已变动，请重新选择。')
        }
      }
    } else if (kind === 'frames' || kind === 'shots') {
      go('shots')
      if (pos >= 0) focus((n) => n + 1)
      if (retry && pos >= 0 && (kind === 'frames' || kind === 'shots'))
        setFrameBatch(
          visit.remaining?.length
            ? { episodes: p.episodes.map((_, index) => index), remaining: visit.remaining }
            : { episodes: [i], id: visit.shotId },
        )
    } else {
      go('script')
      setOutline(kind === 'outline')
      setHelper(true)
    }
    if (visit.shotId && pos < 0) notify('原镜头已变动，请核对当前分集。')
  }, [visit, visible])
  function speak(role: 'user' | 'assistant', text: string) {
    update({ messages: [...current.current.messages, { role, text }] })
  }
  useEffect(() => {
    const box = feed.current
    if (!box || !visible) return
    box.scrollTop = box.scrollHeight
    // Keep the start of a long review readable in the narrow sidebar.
    const answer = box.querySelector('.chat-answer:nth-last-child(2)')
    if (answer && !busy && paused) {
      const offset = answer.getBoundingClientRect().top - box.getBoundingClientRect().top
      if (offset < 0) box.scrollTop += offset - 8
    }
  }, [p.messages, progress, thread, error, helper, paused, visible])
  useEffect(() => {
    mounted.current = true
    if (initial) {
      started()
      run('outline')
    }
    return () => {
      mounted.current = false
      controller.current?.abort()
    }
  }, [])

  async function send(question: string, range?: { start: number; end: number }, resume = false) {
    if (agentBusy || controller.current || !question) return
    const task = background.begin(p.id, {
      title: range ? '逐集审阅' : chatNames[target.kind] + '对话',
      kind: 'chat',
      episode: index + 1,
      pausable: !!range,
      model: labels[p.agents[chatRoles[target.kind]]],
    })
    if (!task) return
    const abort = task.controller
    let failure: string | undefined
    controller.current = abort
    const source = current.current
    if (!resume || instruction.trim() === question) setInstruction('')
    setError('')
    setProgress('正在与' + chatNames[target.kind] + '讨论…')
    const waiting = () =>
      setRender({
        since: Date.now(),
        service: labels[source.agents[chatRoles[target.kind]]],
        minutes: textLimit,
      })
    setPaused(true)
    let queue: ReviewQueue | undefined =
      range && target.kind === 'script'
        ? resume
          ? source.scriptReview
          : { ...range, next: range.start, questionIndex: source.messages.length, outline: target.outline }
        : undefined
    if (!resume)
      update({
        messages: [...source.messages, { role: 'user', text: question, thread }],
        ...(queue ? { scriptReview: queue } : {}),
      })
    try {
      if (queue) {
        // Each successful reply and its next position go into one project save.
        // A failed or cancelled call leaves the cursor at that episode.
        while (queue) {
          abort.signal.throwIfAborted()
          const n: number = queue.next
          await task.step(
            { episode: n, percent: Math.floor((100 * (n - queue.start)) / (queue.end - queue.start + 1)) },
            false,
          )
          waiting()
          setProgress(
            '正在审阅第 ' + n + ' 集 · ' + (n - queue.start + 1) + ' / ' + (queue.end - queue.start + 1),
          )
          const reply = await askAgent(
            current.current,
            { kind: 'script', scope: 'all', focus: n, outline: queue.outline },
            question,
            abort.signal,
            queue,
          )
          abort.signal.throwIfAborted()
          queue = n < queue.end ? { ...queue, next: n + 1 } : undefined
          update({ messages: [...current.current.messages, { ...reply, thread }], scriptReview: queue })
        }
        return
      }
      waiting()
      const reply = await askAgent(source, target, question, abort.signal)
      abort.signal.throwIfAborted()
      update({ messages: [...current.current.messages, { ...reply, thread }] })
    } catch (err) {
      const reason = abort.signal.aborted ? '已停止对话，原稿未变动。' : message(err)
      const text = queue
        ? '第 ' + queue.next + ' 集审阅中断，已完成 ' + (queue.next - queue.start) + ' 集。' + reason
        : reason
      failure = text
      if (!resume && (!queue || queue.next === queue.start)) setInstruction(question)
      update({ messages: [...current.current.messages, { role: 'assistant', text, thread }] })
    } finally {
      controller.current = null
      setRender(undefined)
      setProgress('')
      task.end(failure)
    }
  }

  function resolve(selected: number[], decision: 'applied' | 'discarded', renderNow = false) {
    if (agentBusy || review === undefined || controller.current) return
    try {
      const project = decide(current.current, review, selected, decision)
      const change = project.messages[review].chat!.changes[selected[0]]
      setReview(undefined)
      update(project)
      if (decision === 'discarded') return
      if (change.kind === 'script') {
        setIndex(change.episode - 1)
        setOutline(change.field !== 'body')
      }
      if (change.kind === 'video' || change.kind === 'shots') {
        select(project.episodes[change.episode - 1].shots.findIndex((s) => s.id === change.id))
      }
      if (renderNow && (change.kind === 'assets' || change.kind === 'video'))
        run(change.kind === 'assets' ? 'image' : 'video', change.id, false, true)
      else notify('已应用 ' + selected.length + ' 项修改。')
    } catch (err) {
      notify(message(err))
    }
  }

  function startImages(options: BatchOptions, units: ImageUnit[], preview: boolean, parallel = false) {
    if (agentBusy || controller.current || !units.length) return
    const { scope } = options
    const i = scope.kind === 'episode' ? scope.episode - 1 : index
    const jobs = imageSteps(current.current, i, units)
    setImageBatch(undefined)
    setAssetView(preview ? options : { ...options, omitted: undefined })
    setIndex(i)
    if (parallel && !preview) {
      const project = current.current
      const note = instruction.trim()
      setInstruction('')
      for (const group of imageGroups(project, units)) {
        const batch = imageSteps(project, i, group)
        const first = batch[0]
        const model = mediaSummary(mediaAgent(project, 'image'), 'image', connections)
        void background.run(
          project.id,
          {
            title: first.label + (batch.length > 1 ? ' 等 ' + batch.length + ' 项' : ''),
            kind: 'image',
            model,
            desk: true,
            episode: i + 1,
            assetId: first.id,
            imageMode: options.mode,
            batch: true,
            pausable: batch.length > 1,
            locks: jobLocks(project, batch, note),
          },
          async (task) => {
            for (const [pos, step] of batch.entries()) {
              await task.step(
                {
                  detail: step.label,
                  assetId: step.id,
                  percent: Math.floor((pos * 100) / batch.length),
                  remaining: group.slice(pos).flatMap(imageIds),
                },
                slotFor(current.current, step),
              )
              await performStep(() => current.current, update, step, note, task.signal, {
                customImageReferences: connections?.media?.customImage?.references === true,
              })
            }
            task.releaseSlot()
            if (!(await checkpoint(project.id))) throw Error('保存失败，请备份工作区中的图片。')
          },
        )
      }
      openTasks()
      return
    }
    void execute({ jobs, note: instruction.trim(), batch: options, preview })
  }

  function openVideos(id?: string, retake = false, bulk = false) {
    if (controller.current) return
    const project = current.current
    const agent = shotVideoAgent(
      project,
      project.episodes[index]?.shots.find((s) => s.id === id),
    )
    const comfy = connections?.media?.comfyui
    const canStart =
      agent.provider === 'comfyui' &&
      (agent.model === h3Model.id
        ? comfy?.canStartH3
        : comfy?.canStart ||
          (agent.model === wan14Model.id && comfy?.canStart14) ||
          (agent.model === wanSoundModel.id && comfy?.canStartSound))
    if (!bulk) {
      const { blocked, chosen } = planVideos(project, {
        range: id ? 'shots' : 'episode',
        index,
        selected: id ? new Set([id]) : undefined,
        retakeId: id,
      })
      if (blocked.length)
        return notify(
          'ComfyUI 单镜最长 5 秒，请在「编辑镜头」中将第 ' +
            (blocked[0].pos + 1) +
            ' 个镜头改为 3 至 5 秒。也可用「批量生成视频」跳过。',
        )
      if (!chosen.length) return notify('没有待生成的镜头，离线预演不会覆盖正式视频。')
      // A14B readiness depends on the selected shots, not the project default.
      if (
        !project.mediaAgents?.premiumVideo &&
        agent.provider !== 'customVideo' &&
        !supportsLightX2V(agent) &&
        !mediaReady(agent, 'video', connections) &&
        !canStart
      )
        return settings()
    }
    setVideoBatch({ index, id, retake, replace: !bulk && !id && !videos && !!previews })
  }

  function canDesign(target: DeskTarget, edit = false) {
    if (agentBusy) return false
    const project = current.current
    const job = designJob(project, target)
    if (!job) return false
    const locks = jobLocks(project, [job])
    if (edit && target.kind === 'image') locks?.push('assetDescription:' + target.assetId)
    return !!locks && background.canBegin(p.id, locks)
  }

  function saveDesign(target: DeskTarget, edit: DeskEdit) {
    try {
      if (!canDesign(target, true)) throw Error('制作任务正在使用此内容，请稍后再保存。')
      update(editDesign(current.current, target, edit))
      return true
    } catch (e) {
      notify(message(e))
      return false
    }
  }

  function submitDesign(target: DeskTarget, note: string, syncFrames = false) {
    const project = current.current
    const job = designJob(project, target)
    if (agentBusy || !job) return notify('制作对象已变动，请重新选择。')
    const kind = job.action
    if (kind !== 'image' && project.episodes[job.index].shots.some((s) => s.pendingRun))
      return notify('请先处理本集待找回的镜头。')
    if (kind === 'shots') {
      if (!written(project) || !project.assets.length) return notify('请先完成正文并建立制作资产库。')
      const director = project.agents.director
      if (!canUse(director, connections) || invalidOptions(director, optionsFor(project, kind), connections))
        return notify('请在助手分工中检查分镜导演的模型设置。')
    }
    if (kind === 'image' && !mediaReady(mediaAgent(project, kind), kind, connections))
      return notify('请在助手分工中检查图片生成服务。')
    const jobs = job.action === 'frames' ? frameSteps(project, { episodes: [job.index] }) : []
    if (kind === 'frames' && !jobs.length) return notify('本集画面已经补齐。')
    const locks = jobLocks(
      project,
      syncFrames ? [job, { action: 'frames', index: job.index, planned: true }] : [job],
      note,
    )
    if (!locks || !background.canBegin(p.id, locks))
      return notify('同一分集、角色或所需参考图正在制作，请稍后再试。')
    const title = job.action === 'frames' ? '第 ' + (job.index + 1) + ' 集 · 补齐画面' : job.label
    const model =
      kind === 'shots'
        ? labels[project.agents.director]
        : mediaSummary(mediaAgent(project, 'image'), 'image', connections)
    const batch = syncFrames || jobs.length > 1
    void background.run(
      project.id,
      {
        title,
        model,
        kind,
        desk: true,
        locks,
        batch,
        pausable: batch,
        episode: job.index + 1,
        assetId: kind === 'image' ? job.id : undefined,
      },
      async (task) => {
        let count = 0
        if (job.action === 'frames') {
          count = await drawFrames(jobs, task, note)
        } else {
          await task.step({ detail: title }, slotFor(current.current, job))
          await performStep(() => current.current, update, job, note, task.signal, {
            customImageReferences: connections?.media?.customImage?.references === true,
            onStoryboard(_, done, total) {
              task.progress('导演逐镜审查 ' + done + ' / ' + total, Math.floor((done * 100) / total))
            },
          })
          if (syncFrames)
            count = await drawFrames(frameSteps(current.current, { episodes: [job.index] }), task)
        }
        task.releaseSlot()
        if (!(await checkpoint(project.id))) throw Error('制作结果已保留在工作区，但本地保存失败，请先备份。')
        return title + ' · 已完成' + (count ? '，已生成 ' + count + ' 张画面' : '')
      },
    )
  }

  async function drawFrames(jobs: FrameStep[], task: TaskHandle, note = '') {
    const { signal } = task
    const service = storyboardService(current.current, connections)
    if (!service.ready) throw Error(service.notice)
    let completed = 0
    for (const { index: i, pos, id, kind } of jobs) {
      const label =
        '第 ' + (i + 1) + ' 集 · 镜头 ' + (pos + 1) + ' · ' + (kind === 'first' ? '首帧' : '关键帧')
      await task.step(
        {
          episode: i + 1,
          shotId: id,
          detail: label,
          remaining: jobs.slice(completed).map((j) => j.id + ':' + j.kind),
          model: service.label,
          percent: Math.floor((completed * 100) / jobs.length),
        },
        service.local || 'cloudImage',
      )
      signal.throwIfAborted()
      const project = current.current
      const shot = project.episodes[i]?.shots[pos]
      if (!shot || shot.id !== id) throw Error('分镜已变化，请重新选择。')
      if (!task.desk && followTask.current) {
        setIndex(i)
        select(pos)
      }
      const detail = label + ' · ' + (completed + 1) + ' / ' + jobs.length + ' 张'
      if (task.desk) task.progress(detail)
      else {
        setProgress(detail)
        setRender({ since: Date.now(), service: service.label, minutes: imageTimeout, queued: service.local })
      }
      try {
        const image = await drawStoryFrame(
          project,
          i,
          shot,
          kind,
          signal,
          connections?.media?.customImage?.references === true,
          note,
        )
        signal.throwIfAborted()
        if (current.current.episodes[i]?.shots[pos] !== shot) throw Error('分镜已变化，请重新选择。')
        const patch: Partial<Shot> =
          kind === 'first'
            ? {
                firstFrame: image,
                frameReview: undefined,
                storyFirst: true,
                autoFrameKey: undefined,
                videoOutdated: !!shot.video,
                framesOutdated: !!shot.keyFrame,
              }
            : { keyFrame: image, framesOutdated: undefined }
        update({
          episodes: current.current.episodes.map((ep, j) =>
            j === i ? { ...ep, shots: ep.shots.map((s) => (s.id === id ? { ...s, ...patch } : s)) } : ep,
          ),
        })
        completed++
      } catch (e) {
        signal.throwIfAborted()
        throw Error(label + ' · ' + message(e) + ' 已保留分镜和完成的图片，可在分镜页补齐剩余画面。')
      }
    }
    return completed
  }

  async function fillFrames(jobs: FrameStep[]) {
    if (agentBusy || controller.current || !jobs.length) return
    const task = background.begin(p.id, {
      title: '分镜配图',
      kind: 'frames',
      locks: jobLocks(
        current.current,
        jobs.map(({ id, index }) => ({ action: 'frames', index, id })),
      ),
      batch: jobs.length > 1,
      pausable: jobs.length > 1,
      episode: jobs[0].index + 1,
      shotId: jobs[0].id,
    })
    if (!task) return
    let failure: string | undefined
    followTask.current = true
    setFrameBatch(undefined)
    const abort = task.controller
    controller.current = abort
    setHelper(true)
    setError('')
    speak('user', '制作分镜画面 · ' + jobs.length + ' 张')
    try {
      const count = await drawFrames(jobs, task)
      speak('assistant', storyboard.label + ' · 已生成 ' + count + ' 张分镜画面。可以逐镜查看首帧和关键帧。')
    } catch (e) {
      const reason = abort.signal.aborted
        ? '已停止配图，完成的画面已保留。可在分镜页补齐剩余画面。'
        : message(e)
      failure = reason
      setError(reason)
      speak('assistant', reason)
    } finally {
      controller.current = null
      setProgress('')
      setRender(undefined)
      task.end(failure)
    }
  }

  async function execute(request: Request) {
    if (agentBusy || controller.current) return
    followTask.current = true
    const { jobs, note } = request
    const { action } = jobs[0]
    if (
      action === 'shots' &&
      jobs.some((j) => current.current.episodes[j.index].shots.some((s) => s.pendingRun))
    ) {
      setPending(undefined)
      return notify('请先处理本集待找回的镜头，再重新拆分。')
    }
    const titles = {
      image: '制作资产',
      video: '生成视频',
      shots: '制作分镜',
      body: '编写正文',
      outline: '生成大纲',
      analyze: '分析剧本',
    }
    const task = background.begin(p.id, {
      title: titles[action],
      kind: action,
      locks: jobLocks(
        current.current,
        action === 'shots' && storyboard.enabled
          ? [...jobs, ...jobs.map(({ index }) => ({ action: 'frames' as const, index, planned: true }))]
          : jobs,
        note,
      ),
      episode: jobs[0].index + 1,
      imageMode: request.batch?.mode,
      pausable: jobs.length > 1 || (action === 'shots' && storyboard.enabled),
      batch: jobs.length > 1,
    })
    if (!task) return
    const abort = task.controller
    let failure: string | undefined
    abort.signal.addEventListener(
      'abort',
      () => {
        if (activeRun.current) void receipt(activeRun.current, 'cancel').catch(() => {})
      },
      { once: true },
    )
    controller.current = abort
    setPending(undefined)
    setHelper(true)
    setError('')
    setPaused(false)
    if (!request.retake && !request.preview) setInstruction('')
    const providers = new Set(jobs.map((job) => providerFor(current.current, action, job)))
    let provider = providerFor(current.current, action, jobs[0])
    let demos = 0
    const batchLabel = request.batch && scopeTitle(request.batch.scope)
    const count = jobs.reduce((n, j) => n + (j.unit ? imageIds(j.unit).length : 1), 0)
    const calls = jobs.filter((job) => !job.unit?.reuse).length
    speak(
      'user',
      (batchLabel
        ? batchLabel + ' · 补齐 ' + count + ' 项配图，预计生成 ' + calls + ' 次'
        : jobs.length > 1
          ? (action === 'video'
              ? provider === 'demo' && providers.size === 1
                ? '批量制作离线预演'
                : '批量生成视频'
              : '批量制作') +
            ' · ' +
            jobs.length +
            ' 项'
          : jobs[0].label) + (note ? '\n' + note : ''),
    )
    let done = 0
    let flagged = 0
    let skipped = 0
    let drawn = 0
    let checking = false
    try {
      for (const job of jobs) {
        provider = providerFor(current.current, action, job)
        const target =
          action === 'video'
            ? current.current.episodes[job.index].shots.find((s) => s.id === job.id)
            : undefined
        const chosenAgent = target ? shotVideoAgent(current.current, target) : mediaAgents.video
        const activeModel = job.recover ? target?.pendingRun?.model : job.localModel
        const renderingAgent = activeModel
          ? { ...chosenAgent, model: activeModel, provider: 'comfyui' as const }
          : chosenAgent
        await task.step(
          {
            episode: job.index + 1,
            shotId: action === 'video' ? job.id : undefined,
            assetId: action === 'image' ? job.id : undefined,
            remaining:
              (action === 'video' && jobs.length > 1) || job.unit
                ? jobs.slice(done + skipped).flatMap((j) => (j.unit ? imageIds(j.unit) : j.id ? [j.id] : []))
                : undefined,
            model:
              action === 'video'
                ? mediaSummary(renderingAgent, 'video', connections)
                : action === 'image'
                  ? mediaSummary(mediaAgents.image, 'image', connections)
                  : providerLabel(provider),
            detail: job.label,
            percent: jobs.length > 1 ? Math.floor(((done + skipped) * 100) / jobs.length) : undefined,
          },
          // Video acquires resources at the actual director, frame or render
          // stage. A pending frame confirmation must not hold the GPU.
          slotFor(current.current, job),
        )
        abort.signal.throwIfAborted()
        if (action === 'image') setActiveAssets(job.unit ? imageIds(job.unit) : [job.id!])
        if (followTask.current && action === 'video' && provider !== 'demo') {
          setIndex(job.index)
          select(current.current.episodes[job.index].shots.findIndex((s) => s.id === job.id))
        }
        if (target && !job.recover && provider === 'comfyui' && jobs.length > 1) {
          const list = current.current.episodes[job.index].shots
          const prev = list[list.indexOf(target) - 1]
          if (
            target.pendingRun ||
            ((job.localModel || chosenAgent.model) === wanSoundModel.id &&
              target.s2v?.continuity === 'previous' &&
              !previousMotion(target, prev))
          ) {
            skipped++
            speak(
              'assistant',
              job.label + ' · ' + (target.pendingRun ? '等待找回上次任务' : '上镜未通过，已暂停此接续镜'),
            )
            continue
          }
        }
        const completed: string[] = []
        if (job.recover && target?.pendingRun) completed.push(target.pendingRun.id)
        const status = job.label + ' · ' + (done + skipped + 1) + ' / ' + jobs.length
        const mode =
          action === 'video' && supportsLightX2V(renderingAgent)
            ? wanAcceleration(
                renderingAgent,
                'video',
                current.current.episodes[job.index].shots.find((s) => s.id === job.id),
              ).lightx2v
            : undefined
        const localService =
          action === 'video'
            ? '本机 ' +
              wanLabel(renderingAgent.model) +
              ' · ' +
              (job.recover ? target?.pendingRun?.resolution : renderingAgent.resolution || '480p') +
              (mode === undefined ? '' : ' · ' + samplingLabel(mode))
            : '本机 ComfyUI'
        setProgress(status)
        if (job.unit?.reuse || provider === 'demo') setRender(undefined)
        else {
          const local = provider === 'comfyui'
          const minutes =
            action === 'image'
              ? local
                ? comfyImageTimeout
                : imageTimeout
              : action === 'video'
                ? local
                  ? comfyVideoTimeout
                  : videoTimeout
                : textLimit
          setRender({
            since: Date.now(),
            service: local ? localService : providerLabel(provider),
            minutes,
            queued: local,
          })
        }
        function cacheShot(patch: Partial<Shot>) {
          abort.signal.throwIfAborted()
          update({
            episodes: current.current.episodes.map((ep, i) =>
              i !== job.index
                ? ep
                : {
                    ...ep,
                    shots: ep.shots.map((s) => (s.id === job.id ? { ...s, ...patch } : s)),
                  },
            ),
          })
        }
        const result = await performStep(() => current.current, update, job, note, abort.signal, {
          onStoryboard(_, count, total) {
            setProgress(status + ' · 导演逐镜审查 ' + count + ' / ' + total)
          },
          customImageReferences: connections?.media?.customImage?.references === true,
          customVideo: connections?.media?.customVideo?.settings,
          onCloudTask(task) {
            setProgress(status + ' · 查询任务 ' + task.taskId)
          },
          async onStage(stage) {
            const stageLabel = {
              director: '导演编写视频提示词',
              frame: '合成首帧',
              frameCheck: '检查首帧 · 人脸大小、角度、光线和多人同脸',
              reframe: '根据检查建议重构首帧',
              video: '生成视频',
              quality: '本机抽帧质检',
              review: '导演看图复核',
              timing: '导演检查对白 · 本机自动校准与复测',
            }
            setProgress(status + ' · ' + stageLabel[stage])
            const director =
              stage === 'director' || stage === 'review' || (stage === 'frameCheck' && job.vision)
            const gpu =
              stage === 'frame' ||
              stage === 'reframe' ||
              (stage === 'video' && provider === 'comfyui' && !job.recover)
            if (director) {
              if (task.record.slot !== 'text') await task.step({}, 'text')
            } else if (gpu) {
              if (task.record.slot !== 'gpu') await task.step({}, true)
            } else task.releaseSlot()
            abort.signal.throwIfAborted()
            if (stage === 'quality' || stage === 'timing' || stage === 'frameCheck')
              return setRender(undefined)
            if (stage === 'director' || stage === 'review')
              return setRender({
                since: Date.now(),
                service: labels[current.current.agents.director],
                minutes: textLimit,
              })
            const frame = stage === 'frame' || stage === 'reframe'
            const local = provider === 'comfyui'
            setRender({
              since: Date.now(),
              service: frame ? '本机 FLUX.2 Klein 4B' : local ? localService : providerLabel(provider),
              minutes: frame ? comfyImageTimeout : local ? comfyVideoTimeout : videoTimeout,
              queued: local,
            })
          },
          onDirection(draftDirection) {
            cacheShot({ draftDirection })
          },
          confirmFrame(image, direction) {
            abort.signal.throwIfAborted()
            task.releaseSlot()
            deferPreview(false)
            setRender(undefined)
            setProgress(status + ' · 等待确认首帧')
            return new Promise((resolve, reject) => {
              const stop = () => {
                showFrame(undefined)
                reject(abort.signal.reason)
              }
              abort.signal.addEventListener('abort', stop, { once: true })
              showFrame({
                image,
                motion: direction.motion,
                choose(choice) {
                  abort.signal.removeEventListener('abort', stop)
                  showFrame(undefined)
                  resolve(choice)
                },
              })
            })
          },
          onFrame(firstFrame, autoFrameKey) {
            const old = current.current.episodes[job.index].shots.find((s) => s.id === job.id)
            cacheShot({
              firstFrame,
              autoFrameKey,
              storyFirst: undefined,
              framesOutdated: !!old?.keyFrame,
              frameReview: job.frameCheck ? old?.frameReview : undefined,
              videoOutdated: !!old?.video,
            })
          },
          onFrameCheck(report) {
            cacheShot({ frameReview: report })
            setProgress(status + ' · 首帧检查 · ' + report.summary)
          },
          async onLocalRun(s) {
            cacheShot(s)
            if (!(await checkpoint(p.id))) throw Error('无法保存本机任务编号，未提交本次渲染。')
            activeRun.current = s.pendingRun?.id
            if (activeRun.current) completed.push(activeRun.current)
          },
          onRendered(rendered) {
            activeRun.current = undefined
            cacheShot(rendered)
            checking = true
          },
        })
        abort.signal.throwIfAborted()
        task.releaseSlot()
        if (completed.length) {
          if (!(await checkpoint(p.id))) throw Error('项目写入失败，已保留本机任务缓存。')
          for (const id of completed) void receipt(id, 'ack').catch(() => {})
        }
        checking = false
        if (action === 'video') {
          if (provider === 'demo') demos++
          const quality = result.episodes[job.index].shots.find((s) => s.id === job.id)?.quality
          if (quality?.warnings.length || quality?.review?.issues.length) flagged++
        }
        done++
        if (followTask.current) {
          if (action !== 'video') setIndex(job.index)
          if (action === 'body' || action === 'outline') {
            go('script')
            setOutline(action === 'outline')
          }
          if (action === 'shots') {
            go('shots')
            select(0)
          }
          if (action === 'analyze' || action === 'image') go('assets')
        }
        if (action === 'shots' && storyboard.enabled)
          drawn += await drawFrames(frameSteps(current.current, { episodes: [job.index] }), task)
      }
      const report = batchLabel
        ? batchLabel +
          ' · 已补齐 ' +
          count +
          ' 项配图。' +
          (request.preview
            ? '请先查看效果，剩余任务还未提交。'
            : request.batch?.scope.kind === 'episode'
              ? '可以先检查本集效果，其他集不会自动生成。'
              : '')
        : summary(current.current, action, jobs.at(-1)!.index, done, demos)
      speak(
        'assistant',
        (calls ? [...providers].map((id) => providerLabel(id)).join(' / ') : '本机复用') +
          ' · ' +
          report +
          (skipped ? ' 已暂停 ' + skipped + ' 个待找回或依赖前镜的任务。' : '') +
          (drawn ? ' 已同步生成 ' + drawn + ' 张首帧和关键帧。' : '') +
          (flagged ? ' ' + flagged + ' 个镜头有提醒，请在分镜详情查看「视频质检」。' : ''),
      )
      if (request.preview && jobs[0].unit) {
        const { ids, second } = jobs[0].unit
        setSampleIds(second ? [ids[0], second[0]] : [ids[0]])
      }
      if (action === 'analyze') {
        setAssetView(allImages)
        setPortrait(current.current.portrait)
        setModal('portrait')
      }
    } catch (err) {
      const reason = abort.signal.aborted
        ? provider === 'customVideo' && !checking
          ? '已停止本机等待。已提交的云端任务可能继续生成和计费，请在视频生成窗口继续查询。'
          : action === 'shots' && storyboard.enabled
            ? '已停止，已完成的分镜和图片保留，可在分镜页补齐剩余画面。'
            : '已停止任务。'
        : message(err)
      const text =
        (action === 'video' && jobs.length > 1 && jobs[done + skipped]
          ? jobs[done + skipped].label + ' · '
          : '') +
        reason +
        (done ? ' 已保留前 ' + done + ' 项结果。' : '') +
        (checking ? ' 当前镜头的视频已保留，质检未完成。' : '')
      failure = text
      setError(text)
      if (!request.retake) setInstruction(note)
      speak('assistant', text)
    } finally {
      controller.current = null
      activeRun.current = undefined
      setProgress('')
      setRender(undefined)
      setActiveAssets([])
      task.end(failure)
    }
  }
  function run(action: Action, id?: string, all = false, retake = false) {
    if (agentBusy || controller.current || (action !== 'video' && background.current(p.id))) return
    if (action === 'image' && !id) return setImageBatch(allImages)
    if (action === 'video') return openVideos(id, retake)
    const project = current.current
    const i = (action === 'shots' || action === 'body') && id !== undefined ? +id : index
    if ((action === 'analyze' || action === 'shots') && !written(project)) return notify('请先完成全剧正文。')
    if (action === 'shots' && !project.assets.length) return notify('请先分析剧本，建立制作资产库。')
    const jobs = steps(project, action, i, id, all)
    if (action === 'shots' && jobs.some((j) => project.episodes[j.index].shots.some((s) => s.pendingRun)))
      return notify('请先处理本集待找回的镜头，再重新拆分。')
    if (!jobs.length) return notify('当前没有待制作的内容。')
    const provider = providerFor(project, action)
    if (action === 'image') {
      // The media row names the affected service and offers the correct remedy.
      if (!mediaReady(mediaAgent(project, action), action, connections)) return settings()
    } else if (
      provider === 'comfyui' ||
      provider === 'custom' ||
      provider === 'customVideo' ||
      invalidOptions(provider, optionsFor(project, action), connections)
    ) {
      return settings()
    } else if (!canUse(provider, connections)) {
      notify('请先接入对应的模型，或切换到离线演示。')
      configure()
      return
    }
    let warning = ''
    if (action === 'outline' && project.episodes.some((e) => e.outline))
      warning = '将更新全剧大纲，保留正文。'
    if (action === 'body' && !all && project.episodes[i].body)
      warning = '将重写本集正文，当前剧本会保留在历史里。'
    if (action === 'analyze' && project.assets.length)
      warning = '将重新建立资产清单，移除不再匹配的造型及配图。'
    if (action === 'shots' && !all && project.episodes[i].shots.length)
      warning = '将替换本集分镜、分镜画面及其已有视频，请先导出需要保留的素材。'
    if (retake && action === 'image') warning = '已应用设计描述。确认后将生成这张图片，生成成功后替换原图。'
    const request = { jobs, note: retake ? '' : instruction.trim(), warning, retake }
    setParallelShots(false)
    if (warning || jobs.length > 1 || provider !== 'demo' || (action === 'shots' && storyboard.enabled))
      setPending(request)
    else void execute(request)
  }
  function settings() {
    setModal('agents')
  }
  const button = (label: string, click: () => void, primary = false) => (
    <button className={primary ? 'primary' : 'btn'} onClick={click}>
      {label}
      {primary && <ArrowRight size={15} />}
    </button>
  )
  function suggestions() {
    if (tab === 'edit')
      return (
        <>
          <strong>检查成片</strong>
          <small>按集调整片段顺序，预览后导出。如果需要补拍，可以回到分镜。</small>
          {button('返回分镜', () => go('shots'))}
        </>
      )
    if (!allWritten && tab !== 'script')
      return (
        <>
          <strong>还有正文待完成</strong>
          {button('返回剧本', () => go('script'), true)}
        </>
      )
    if (tab === 'shots' && p.assets.length) {
      const targetSeconds = p.audioPlan
        ? Math.round(p.audioPlan.duration)
        : episodeTargetSeconds(p.episodeMinutes)
      const episodeSeconds = episode.shots.reduce((n, s) => n + s.seconds, 0)
      return (
        <>
          <strong>分镜制作</strong>
          <select aria-label="选择制作集" value={index} onChange={(e) => setIndex(+e.target.value)}>
            {p.episodes.map((e, i) => (
              <option key={i} value={i}>
                第 {i + 1} 集 · {e.title}
              </option>
            ))}
          </select>
          {p.audioPlan ? (
            <small>
              音频成片 · {formatTimecode(p.audioPlan.duration)} · {p.audioPlan.bpm} BPM
            </small>
          ) : (
            <EpisodeDurationField
              value={p.episodeMinutes}
              disabled={busy}
              onChange={(episodeMinutes) => update({ episodeMinutes })}
            />
          )}
          <label className="row spread">
            单镜最长
            <select
              value={localVideo ? 5 : p.shotLength}
              disabled={localVideo}
              onChange={(e) => update({ shotLength: +e.target.value })}
            >
              {[5, 8, 10, 15].map((v) => (
                <option key={v} value={v}>
                  {v} 秒
                </option>
              ))}
            </select>
          </label>
          {localVideo && <small>ComfyUI 新分镜单镜最长 5 秒，已有镜头可在「编辑分镜」中调整。</small>}
          {!episode.shots.length ? (
            button('生成第 ' + (index + 1) + ' 集分镜', () => run('shots'), true)
          ) : (
            <>
              <small>
                正式视频 {finished} / {episode.shots.length} · 离线预演 {previews} · 待生成 {videos}
              </small>
              {targetSeconds && (
                <small>
                  本集分镜 {episodeSeconds} 秒 / 目标 {targetSeconds} 秒
                  {p.audioPlan ? '（原声轨）' : `（${formatEpisodeMinutes(p.episodeMinutes)}）`}
                </small>
              )}
              {oldShots && <small className="warn">本集正文已经修改，请先核对分镜。</small>}
              {demoVideo && <small className="warn">当前为离线预演，仅用于检查节奏。</small>}
              {demoVideo &&
                button('切换为本机 Wan', () =>
                  update({ mediaAgents: { ...mediaAgents, video: defaultVideoAgent() } }),
                )}
              {!!videos && button(demoVideo ? '生成本集预演' : '生成本集视频', () => run('video'), !oldShots)}
              {!demoVideo && !videos && !!previews && button('替换本集预演', () => run('video'), !oldShots)}
              {videos < episode.shots.length && button('进入剪辑', () => go('edit'), !videos && !previews)}
              {button('重新拆分本集', () => run('shots'), oldShots)}
            </>
          )}
          {missingShots > 1 && button('补齐全部分镜', () => run('shots', undefined, true))}
        </>
      )
    }
    if (tab === 'assets' && p.assets.length) {
      const byEpisode = assetView.scope.kind === 'episode'
      const start = assetView.scope.kind === 'episode' ? assetView.scope.episode : 1
      const extras = byEpisode ? assetView.extras && assetView.mode !== 'sample' : true
      const upcoming =
        p.episodes.findIndex(
          (_, i) =>
            i + 1 >= start &&
            p.assets.some(
              (a) =>
                !a.image &&
                (extras || a.kind === 'character') &&
                inImageScope(a, { kind: 'episode', episode: i + 1 }),
            ),
        ) + 1
      const quick =
        upcoming === 1 && !p.assets.some((a) => a.image) ? '先做第 1 集' : '继续第 ' + upcoming + ' 集'
      const sequential = upcoming > 0 && p.episodes.length > 1
      return (
        <>
          <strong>确认制作资产</strong>
          <button
            className="soft spread"
            onClick={() => {
              setPortrait(p.portrait)
              setModal('portrait')
            }}
          >
            {p.portrait}
            <ChevronRight size={16} />
          </button>
          {sequential &&
            button(
              quick,
              () =>
                setImageBatch({
                  scope: { kind: 'episode', episode: upcoming },
                  mode: byEpisode && assetView.mode === 'pair' ? 'pair' : 'single',
                  extras,
                }),
              true,
            )}
          {!!missing && button('补齐形象与场景图（' + missing + '）', () => run('image'), !sequential)}
          {button('制作分镜', () => go('shots'), !missing)}
          {button('重新分析剧本', () => run('analyze'))}
        </>
      )
    }
    if (allWritten)
      return (
        <>
          <strong>全剧正文已完成</strong>
          <small>分析会提取角色、不同造型、场景和道具。这一步不会生成图片。</small>
          {tab === 'script' && !p.audioPlan && (
            <EpisodeDurationField
              value={p.episodeMinutes}
              disabled={busy}
              onChange={(episodeMinutes) => update({ episodeMinutes })}
            />
          )}
          {!!p.assets.length && button('查看制作资产', () => go('assets'), !p.stale)}
          {button(
            p.assets.length ? '重新分析剧本' : '分析剧本',
            () => run('analyze'),
            !p.assets.length || !!p.stale,
          )}
          {tab === 'script'
            ? button('请编剧审阅全剧', reviewScript)
            : button('审阅正文', () => {
                go('script')
                setOutline(false)
                setPaused(true)
              })}
          {tab === 'script' && !outline && button('按要求重写本集', () => run('body'))}
        </>
      )
    return (
      <>
        <strong>{ready ? (outline ? '大纲已就绪' : '接下来写哪一集？') : '从故事大纲开始'}</strong>
        {!ready && <small>先确定每一集的剧情走向，也可手动编辑。</small>}
        {!p.audioPlan && (
          <EpisodeDurationField
            value={p.episodeMinutes}
            disabled={busy}
            onChange={(episodeMinutes) => update({ episodeMinutes })}
          />
        )}
        {ready &&
          button(
            (next === 0 ? '生成' : '继续写') + '第 ' + (next + 1) + ' 集正文',
            () => run('body', String(next)),
            true,
          )}
        {!outline && !!episode.body && button('按要求重写本集', () => run('body'))}
        {ready &&
          p.episodes.filter((e) => !e.body.trim()).length > 1 &&
          button('一次写完剩余正文', () => run('body', undefined, true))}
        {button(ready ? '调整全剧大纲' : '生成大纲', () => run('outline'), !ready)}
        {button('补充故事设定', () => setModal('memory'))}
      </>
    )
  }
  return (
    <div className="canvas">
      <aside className="tools" onClickCapture={browse}>
        {panels.map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => go(id)}
            title={label}
            aria-label={label}
            className={!deskVisible && tab === id ? 'on' : ''}
          >
            <Icon />
            <span>{id === 'assets' ? '资产' : label}</span>
          </button>
        ))}
        <button
          title="多窗口制作 · 并行编辑分镜和形象"
          aria-label="多窗口制作"
          className={deskVisible ? 'on' : ''}
          onClick={() => openDesk({ kind: 'choose' })}
        >
          <PanelsTopLeft />
          <span>多窗口</span>
        </button>
        <hr />
        <button
          title="剧本修改历史"
          aria-label="剧本修改历史"
          className={history ? 'on' : ''}
          onClick={() => setHistory(!history)}
        >
          <HistoryIcon />
          <span>历史</span>
        </button>
        <button title="项目记忆" aria-label="项目记忆" disabled={busy} onClick={() => setModal('memory')}>
          <Brain />
          <span>记忆</span>
        </button>
      </aside>
      {history && <History p={p} close={() => setHistory(false)} update={update} busy={busy} />}
      <div className="canvas-center">
        <div className="canvas-head row spread">
          <div className="row">
            <button
              disabled={busy}
              title="重命名项目"
              onClick={() => {
                setName(p.title)
                setModal('rename')
              }}
            >
              {p.title}
            </button>
            <small>{agentBusy ? '制作中 · 只读' : saved}</small>
          </div>
          <div className="row">
            {!deskVisible && (tab === 'script' || tab === 'shots') && localVideo && (
              <SceneOption
                compact
                local
                busy={busy}
                checked={p.simpleScenes}
                change={(simpleScenes) => update({ simpleScenes })}
              />
            )}
            <button className="soft" disabled={busy} onClick={settings}>
              <Workflow size={16} />
              助手分工
            </button>
            {deskVisible ? (
              <button className="soft" onClick={openTasks}>
                本项目 · {background.forProject(p.id).length} 项任务
              </button>
            ) : (
              <button className="icon-btn" aria-label="切换创作助手" onClick={() => setHelper(!helper)}>
                <PanelRight />
              </button>
            )}
          </div>
        </div>
        {p.stale && <div className="notice">剧本有变动，请检查现有资产和分镜是否需要更新。</div>}
        {preview && previewLater && (
          <div className="notice row spread">
            视频制作正在等待确认首帧，其他任务可继续。
            <button className="btn" onClick={() => deferPreview(false)}>
              查看待确认首帧
            </button>
          </div>
        )}
        {!busy && waitingRun && (
          <div className="notice row spread">
            {unresolved.length > 1 && (
              <select
                aria-label="选择待找回的镜头"
                value={runId}
                onChange={(e) => setSelectedRun(e.target.value)}
              >
                {unresolved.map((x) => (
                  <option key={x.run.id} value={x.run.id}>
                    第 {x.index + 1} 集 · 镜头 {x.pos + 1}
                  </option>
                ))}
              </select>
            )}
            <span>
              待找回 {unresolved.length} 镜 · 第 {waitingRun.index + 1} 集 镜头 {waitingRun.pos + 1} ·{' '}
              {receiptStatus?.id === runId ? receiptStatus?.detail : '查询原任务中…'}
            </span>
            {receiptStatus &&
              receiptStatus.id === runId &&
              (['failed', 'cancelled', 'missing'].includes(receiptStatus.state) ? (
                <button
                  className="btn"
                  onClick={() =>
                    update({
                      episodes: p.episodes.map((ep, i) =>
                        i !== waitingRun.index
                          ? ep
                          : {
                              ...ep,
                              shots: ep.shots.map((s) =>
                                s.id === waitingRun.shot.id ? { ...s, pendingRun: undefined } : s,
                              ),
                            },
                      ),
                    })
                  }
                >
                  解除记录，保留旧片
                </button>
              ) : (
                <div className="row">
                  {receiptStatus.state !== 'done' && (
                    <button className="soft" onClick={() => void abandonRun(waitingRun)}>
                      放弃原任务
                    </button>
                  )}
                  <button
                    className="btn"
                    disabled={receiptStatus.state !== 'done'}
                    onClick={() =>
                      void execute({
                        jobs: [
                          {
                            action: 'video',
                            label: '找回本机视频并复核',
                            index: waitingRun.index,
                            id: waitingRun.shot.id,
                            recover: true,
                          },
                        ],
                        note: '',
                      })
                    }
                  >
                    找回并复核
                  </button>
                </div>
              ))}
          </div>
        )}
        {saved === '未保存' && (
          <div className="notice row spread">
            保存失败，请先备份当前进度。
            <button className="btn" disabled={busy} onClick={() => duplicate(p)}>
              另存为副本
            </button>
          </div>
        )}
        <div className="work-stack">
          <div
            hidden={deskVisible}
            className="work-area"
            onClickCapture={browse}
            onKeyDownCapture={browse}
            onChangeCapture={browse}
            onPlayCapture={browse}
          >
            {tab === 'script' ? (
              <ScriptEditor {...{ p, index, setIndex, update, busy, outline, setOutline }} />
            ) : (
              <Production
                visible={visible && !deskVisible}
                {...{ exporting, onSound, focusShot, openDesk, canStartVideo }}
                connections={connections}
                openAgents={settings}
                saveUpload={(source, data) => {
                  if (!mounted.current) return
                  const latest = current.current
                  if (
                    latest.assets.find((a) => a.id === source.id) !== source ||
                    !canDesign({ kind: 'image', assetId: source.id })
                  )
                    return notify('该资产已变更或正在制作，未替换图片。')
                  update({
                    assets: latest.assets.map((a) =>
                      a === source ? { ...a, image: data, imageOutdated: false } : a,
                    ),
                  })
                }}
                assetView={assetView}
                setAssetView={setAssetView}
                openBatch={() => setImageBatch(assetView)}
                openVideoBatch={() => openVideos(undefined, false, true)}
                openFrames={setFrameBatch}
                syncFrames={storyboard.enabled}
                canDraw={storyboard.ready}
                activeAssets={activeAssets}
                {...{
                  p,
                  tab,
                  index,
                  setIndex,
                  update,
                  busy,
                  run,
                  notify,
                  selected,
                  select,
                  discussAsset,
                  assetId,
                }}
              />
            )}
          </div>
          <DesignDesk
            p={p}
            deskDirty={deskDirty}
            connections={connections}
            visible={visible && deskVisible}
            target={deskOpen}
            consumed={() => setDeskOpen(undefined)}
            hide={() => setDeskVisible(false)}
            canRun={canDesign}
            submit={submitDesign}
            save={saveDesign}
          />
        </div>
      </div>
      {helper && !deskVisible && (
        <aside className="helper">
          <header className="row spread">
            <h3 className="row">
              <Sparkles size={17} />
              创作助手
            </h3>
            <div className="row">
              <button className="icon-btn" disabled={busy} onClick={settings} title="配置助手">
                <Settings2 />
              </button>
              <button className="icon-btn" aria-label="收起助手" onClick={() => setHelper(false)}>
                <X />
              </button>
            </div>
          </header>
          <div className="feed" ref={feed}>
            {p.prompt && <p className="bubble user">{limited(p.prompt)}</p>}
            <MessageHistory messages={p.messages} thread={thread} busy={busy} review={setReview} />
            {agentBusy ? (
              <div className="stack choices">
                <small>制作期间可以切换页面、查看素材和播放视频。暂停 Agent 任务后即可编辑。</small>
                <button className="btn" onClick={openTasks}>
                  查看制作队列
                </button>
              </div>
            ) : status ? (
              <div className="stack choices">
                <span className="row">
                  <LoaderCircle size={16} className="spin" />
                  {status.state === 'queued'
                    ? status.slot === 'text'
                      ? '等待文字模型'
                      : status.slot === 'cloudImage'
                        ? '等待云端生图'
                        : '等待本机显卡'
                    : status.state === 'paused'
                      ? '已暂停'
                      : progress || status.title}
                </span>
                {status.state === 'running' && render && <RenderTime {...render} />}
                <button className="btn" onClick={openTasks}>
                  查看制作队列
                </button>
                <button className="btn" onClick={stopJob}>
                  <Square size={12} />
                  停止
                </button>
              </div>
            ) : paused ? (
              <button className="btn" onClick={() => setPaused(false)}>
                <RotateCw size={14} />
                继续创作
              </button>
            ) : (
              <div className="choices stack">
                {error && (
                  <button className="soft warn" onClick={settings}>
                    检查模型和分工 <ChevronRight size={14} />
                  </button>
                )}
                {suggestions()}
                {tab !== 'edit' && (
                  <button className="soft pause" onClick={() => setPaused(true)}>
                    暂不推进
                  </button>
                )}
              </div>
            )}
          </div>
          <ChatInput
            {...{
              p,
              target,
              busy,
              connections,
              instruction,
              setInstruction,
              settings,
              configure,
              send,
              choose,
            }}
            showModes={tab === 'shots'}
            videoMode={(on) => {
              setRetaking(on)
              setPaused(false)
            }}
          />
        </aside>
      )}
      {soundPanel}
      {review !== undefined && p.messages[review]?.chat && (
        <Review p={p} chat={p.messages[review].chat} close={() => setReview(undefined)} resolve={resolve} />
      )}
      {modal === 'memory' && <Memory p={p} close={() => setModal(null)} update={update} />}
      {modal === 'rename' && (
        <Modal title="重命名项目" close={() => setModal(null)}>
          <div className="stack">
            <input
              autoFocus
              aria-label="项目名称"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              disabled={!name.trim()}
              className="primary"
              onClick={() => {
                update({ title: name.trim() }, '重命名')
                setModal(null)
              }}
            >
              保存
            </button>
          </div>
        </Modal>
      )}
      {modal === 'agents' && (
        <Modal title="创作助手分工" wide close={() => setModal(null)}>
          <div className="stack">
            <Agents
              agents={p.agents}
              agentOptions={p.agentOptions}
              mediaAgents={mediaAgents}
              simpleScenes={p.simpleScenes}
              change={(settings) => update(settings)}
              connections={connections}
              configure={configure}
              scope="project"
              saveFailed={saved === '未保存'}
            />
            <small>
              在「分镜」中调整镜头时长。批量生成视频可以补缺、替换离线预演。正式视频请在镜头详情单独点「重新生成」。
            </small>
            <button className="primary" onClick={() => setModal(null)}>
              完成
            </button>
          </div>
        </Modal>
      )}
      {visible && tab === 'assets' && modal === 'portrait' && (
        <Modal title="选择角色形象形式" wide close={() => setModal(null)}>
          <div className="stack">
            <small>为下一步生成的角色选择默认构图，已有图片保持不变。</small>
            {portraits.map((v, i) => (
              <button
                key={v}
                className={'portrait-option ' + (portrait === v ? 'active' : '')}
                onClick={() => setPortrait(v)}
              >
                <b>{v}</b>
                <small>
                  {
                    [
                      '完整展示单个角色的造型与姿态',
                      '头肩特写及正面、侧面、背面，方便保持人物一致',
                      '头肩特写及服装展示架三视图，突出衣料和配饰',
                    ][i]
                  }
                </small>
              </button>
            ))}
            <MediaAgents
              imageOnly
              value={mediaAgents}
              change={(next) => update({ mediaAgents: next })}
              connections={connections}
              configure={configure}
            />
            <button
              className="primary"
              onClick={() => {
                update({ portrait })
                setModal(null)
              }}
            >
              确认形式
            </button>
          </div>
        </Modal>
      )}
      {visible && preview && !previewLater && (
        <Modal title="确认镜头首帧" wide close={() => controller.current?.abort()}>
          <div className="vb">
            <img
              className="pr-large"
              style={{ maxHeight: '49vh' }}
              src={preview.image}
              alt="待确认的剧情首帧"
            />
            <small>请检查人物、服装、手脚姿势和道具接触位置。重画只调用本机 Klein，取消会保留原片。</small>
            <details>
              <summary>导演动作提示词</summary>
              <small>{preview.motion}</small>
            </details>
            <div className="row wrap">
              <button className="btn" onClick={() => controller.current?.abort()}>
                取消生成
              </button>
              <button className="btn" onClick={() => deferPreview(true)}>
                稍后确认
              </button>
              <button className="btn" onClick={() => preview.choose('redo')}>
                重画首帧
              </button>
              <button className="primary" onClick={() => preview.choose('use')}>
                用这张生成视频
              </button>
            </div>
          </div>
        </Modal>
      )}
      {visible && frameBatch && (
        <StoryboardImages
          scope={frameBatch}
          p={p}
          connections={connections}
          close={() => setFrameBatch(undefined)}
          start={(jobs) => void fillFrames(jobs)}
          configure={() => {
            setFrameBatch(undefined)
            settings()
          }}
        />
      )}
      {visible && videoBatch && (
        <VideoBatch
          {...{ p, selected, connections, refresh }}
          initial={videoBatch}
          note={videoBatch.retake ? '' : instruction.trim()}
          configure={(section) => {
            if (!section) setVideoBatch(undefined)
            configure(section)
          }}
          close={() => setVideoBatch(undefined)}
          submit={(jobs, note, options) => {
            if (
              agentBusy ||
              controller.current ||
              !background.canBegin(p.id, jobLocks(current.current, jobs, note))
            )
              return notify('所选分集或参考图正在制作，请调整选择或稍后再试。')
            if (options) update(options)
            setVideoBatch(undefined)
            void execute({
              jobs,
              note,
              retake: videoBatch.retake,
            })
          }}
        />
      )}
      {visible && imageBatch && (
        <ImageBatch
          p={p}
          allowParallel={!['comfyui', 'demo'].includes(mediaAgents.image.provider)}
          initial={imageBatch}
          index={index}
          model={mediaSummary(mediaAgents.image, 'image', connections)}
          notice={
            mediaAgents.image.provider === 'demo'
              ? '使用离线预演，不调用模型。'
              : submissionNotice('image', mediaAgents.image.provider, connections, mediaAgents.image.model)
          }
          ready={mediaReady(mediaAgents.image, 'image', connections)}
          configureImageApi={
            mediaAgents.image.provider === 'custom' ? () => configure('imageApi') : undefined
          }
          instruction={instruction.trim()}
          setup={() => {
            setImageBatch(undefined)
            settings()
          }}
          close={() => setImageBatch(undefined)}
          start={startImages}
        />
      )}
      {visible && tab === 'assets' && samples.length > 0 && (
        <Modal title="查看试生成效果" wide close={() => setSampleIds([])}>
          <div className="stack">
            <div className="ib-preview">
              {samples.map((a) => (
                <figure key={a.id}>
                  <img src={a.image} alt={a.name + ' ' + a.variant} />
                  <figcaption>{[a.name, a.variant].filter(Boolean).join(' · ')}</figcaption>
                </figure>
              ))}
            </div>
            <small>已保存到资产库。其余图片还未提交，可以先修改造型。</small>
            <div className="row wrap">
              <button className="btn" onClick={() => setSampleIds([])}>
                返回资产库
              </button>
              <button
                className="primary"
                onClick={() => {
                  setSampleIds([])
                  setImageBatch(assetView)
                }}
              >
                继续选择
              </button>
            </div>
          </div>
        </Modal>
      )}
      {pending && (
        <Modal title="确认制作" close={() => setPending(undefined)}>
          <div className="stack">
            <strong>
              {!pendingMedia && providerLabel(pendingProvider) + ' · '}
              {pending.jobs[0].label}
              {pending.jobs.length > 1 ? ' 等 ' + pending.jobs.length + ' 项' : ''}
            </strong>
            {pendingModel && <small>{pendingModel}</small>}
            {localVideo &&
              (pendingAction === 'outline' || pendingAction === 'body' || pendingAction === 'shots') && (
                <SceneOption
                  local
                  videoModel={mediaAgents.video.model}
                  checked={p.simpleScenes}
                  change={(simpleScenes) => update({ simpleScenes })}
                />
              )}
            {pending.warning && <p>{pending.warning}</p>}
            {pendingAction === 'shots' && (
              <>
                <small>导演会为每镜标注常规或精品并说明理由，可在分镜详情手动调整。</small>
                {pending.jobs.length > 1 && (
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={parallelShots}
                      onChange={(e) => setParallelShots(e.target.checked)}
                    />
                    分集并行 · 最多同时拆 2 集。各集独立执行，可在任务中心分别停止。
                  </label>
                )}
                <label className="row">
                  <input
                    type="checkbox"
                    checked={storyboard.enabled}
                    disabled={!storyboard.ready}
                    onChange={(e) => update({ storyFrames: e.target.checked })}
                  />
                  同步生成首帧和关键帧
                </label>
                {(storyboard.enabled || !storyboard.ready) && (
                  <small className="warn">
                    {storyboard.enabled && '每镜 2 张，分镜完成后逐镜生成，关键帧可参考首帧。'}
                    {storyboard.notice}
                  </small>
                )}
              </>
            )}
            {pendingProvider !== 'demo' && (
              <small className="warn">
                {submissionNotice(
                  pending.jobs[0].action,
                  pendingProvider,
                  connections,
                  mediaAgents.image.model,
                )}
                {pendingProvider === 'custom' && (
                  <button type="button" className="media-connect" onClick={() => configure('imageApi')}>
                    配置图片 API
                  </button>
                )}
              </small>
            )}
            <button
              className="primary"
              disabled={
                agentBusy || (pendingProvider === 'custom' && !connections?.media?.customImage?.ready)
              }
              onClick={() => {
                if (!parallelShots || pendingAction !== 'shots' || pending.jobs.length < 2)
                  return void execute(pending)
                setPending(undefined)
                setInstruction('')
                for (const job of pending.jobs)
                  submitDesign({ kind: 'shots', index: job.index }, pending.note, storyboard.enabled)
                openTasks()
              }}
            >
              确认生成
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
