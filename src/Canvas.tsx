import { useEffect, useRef, useState } from 'react'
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
  RotateCw,
  Settings2,
  Sparkles,
  Square,
  Workflow,
  X,
} from 'lucide-react'
import { labels, planned, portraits, record, written } from './project.ts'
import { canUse, loginPending, message } from './api.ts'
import type { Connections } from './api.ts'
import { isTextCLI, type ChatTarget, type Project, type ReviewQueue } from './types.ts'
import { askAgent, chatRoles, chatNames, decide, threadKey } from './chat.ts'
import { Bubble, ChatInput, Review } from './ChatPanel.tsx'
import { Modal, RenderTime, type WaitInfo } from './ui.tsx'
import {
  defaultTextTimeout,
  imageTimeout,
  videoTimeout,
  comfyImageTimeout,
  comfyVideoTimeout,
} from './timeouts.ts'
import { Agents } from './Agents.tsx'
import { MediaAgents } from './MediaAgents.tsx'
import { mediaAgent, mediaReady, mediaSummary } from './media.ts'
import { optionSummary, invalidOptions } from './agentSettings.ts'
import { perform, providerFor, optionsFor, steps, imageSteps } from './generate.ts'
import { ImageBatch, imageIds, scopeTitle, type BatchOptions } from './ImageBatch.tsx'
import { inImageScope, type ImageUnit } from './imagePlan.ts'
import type { Action, Step } from './generate.ts'
import { History, Memory, ScriptEditor } from './Script.tsx'
import { Production } from './Production.tsx'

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
  commit: (project: Project) => void
  notify: (text: string) => void
  configure: () => void
  connections?: Connections
  initial: boolean
  started: () => void
  onBusy: (busy: boolean) => void
  saved: string
  duplicate: () => void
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

const limited = (text: string) => (text.length > 280 ? text.slice(0, 280) + '…' : text)
const providerLabel = (provider: ReturnType<typeof providerFor>) =>
  provider === 'comfyui' ? 'ComfyUI' : labels[provider]

function submissionNotice(
  action: Action,
  provider: ReturnType<typeof providerFor>,
  connections?: Connections,
  imageModel?: string,
) {
  if (provider === 'comfyui' && action === 'image') {
    const input =
      imageModel === 'flux-2-klein-4b'
        ? '将提示词和最多两张参考图（风格图、同名角色图）发给本机 ComfyUI。'
        : '只将提示词发给本机 ComfyUI，不发送参考图。'
    return input + '图片保存在本机，不会自动改用付费服务。'
  }
  if (provider === 'comfyui')
    return '本机 ComfyUI 优先使用镜头指定的首帧参考图，其次选择角色或场景素材。没有素材图时按提示词生成。输出为无声视频，首帧和视频会留存在本机。渲染可能较久，失败时不会自动改用付费服务。'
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
  return pending + data + '可能消耗订阅额度或产生费用。'
}

function summary(p: Project, action: Action, i: number, n: number) {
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
  return '已完成 ' + n + ' 个视频片段，可以在剪辑页调整顺序并导出。'
}

export function Canvas({
  p,
  visible,
  commit,
  notify,
  connections,
  configure,
  initial,
  started,
  onBusy,
  saved,
  duplicate,
}: Props) {
  const [tab, setTab] = useState<Tab>('script')
  const [index, setEpisode] = useState(0)
  const [selected, select] = useState(0)
  function setIndex(i: number) {
    if (i !== index) select(0)
    setEpisode(i)
  }
  const [outline, setOutline] = useState(!p.episodes.some((e) => e.body.trim()))
  const [helper, setHelper] = useState(true)
  const [modal, setModal] = useState<'memory' | 'agents' | 'portrait' | 'rename' | null>(null)
  const [history, setHistory] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [single, setSingle] = useState(false)
  const [assetId, setAssetId] = useState<string>()
  const [assetView, setAssetView] = useState<BatchOptions>(allImages)
  const [imageBatch, setImageBatch] = useState<BatchOptions>()
  const [sampleIds, setSampleIds] = useState<string[]>([])
  const [activeAssets, setActiveAssets] = useState<string[]>([])
  const [allShots, setAllShots] = useState(false)
  const [retaking, setRetaking] = useState(false)
  const [review, setReview] = useState<number>()
  const [pending, setPending] = useState<Request>()
  const mediaAgents = { image: mediaAgent(p, 'image'), video: mediaAgent(p, 'video') }
  const localVideo = mediaAgents.video.provider === 'comfyui'
  const pendingAction = pending?.jobs[0].action
  const pendingProvider = pendingAction ? providerFor(p, pendingAction) : 'demo'
  const pendingMedia = pendingAction === 'image' || pendingAction === 'video'
  const pendingModel =
    pendingAction &&
    (pendingMedia
      ? mediaSummary(mediaAgents[pendingAction], pendingAction, connections)
      : pendingProvider !== 'comfyui' &&
        optionSummary(pendingProvider, optionsFor(p, pendingAction), connections))
  const [progress, setProgress] = useState('')
  const [render, setRender] = useState<WaitInfo>()
  const textLimit = connections?.textTimeoutMinutes ?? defaultTextTimeout
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [portrait, setPortrait] = useState(p.portrait)
  const [paused, setPaused] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const current = useRef(p)
  current.current = p
  const busy = !!progress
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
  const videos = episode.shots.filter((s) => !s.video).length
  const missingShots = p.episodes.filter((e) => !e.shots.length).length
  const allWritten = written(p)
  const ready = planned(p)
  const feed = useRef<HTMLDivElement>(null)
  function update(patch: Partial<Project>, label?: string) {
    const changed = { ...current.current, ...patch }
    current.current = label ? record(changed, label) : changed
    commit(current.current)
  }
  function go(to: Tab) {
    setTab(to)
    setRetaking(false)
    setHistory(false)
    setPaused(false)
    setError('')
  }
  function speak(role: 'user' | 'assistant', text: string) {
    update({ messages: [...current.current.messages, { role, text }] })
  }
  useEffect(() => {
    const box = feed.current
    if (!box) return
    box.scrollTop = box.scrollHeight
    // Keep the start of a long review readable in the narrow sidebar.
    const answer = box.querySelector('.chat-answer:nth-last-child(2)')
    if (answer && !busy && paused) {
      const offset = answer.getBoundingClientRect().top - box.getBoundingClientRect().top
      if (offset < 0) box.scrollTop += offset - 8
    }
  }, [p.messages, progress, thread, error, helper, paused, visible])
  useEffect(() => {
    if (initial) {
      started()
      run('outline')
    }
    return () => controller.current?.abort()
  }, [])

  async function send(question: string, range?: { start: number; end: number }, resume = false) {
    if (controller.current || !question) return
    const abort = new AbortController()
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
    onBusy(true)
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
      if (!resume && (!queue || queue.next === queue.start)) setInstruction(question)
      update({ messages: [...current.current.messages, { role: 'assistant', text, thread }] })
    } finally {
      controller.current = null
      setRender(undefined)
      setProgress('')
      onBusy(false)
    }
  }

  function resolve(selected: number[], decision: 'applied' | 'discarded', renderNow = false) {
    if (review === undefined || controller.current) return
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

  function startImages(options: BatchOptions, units: ImageUnit[], preview: boolean) {
    if (controller.current || !units.length) return
    const { scope } = options
    const i = scope.kind === 'episode' ? scope.episode - 1 : index
    const jobs = imageSteps(current.current, i, units)
    setImageBatch(undefined)
    setAssetView(preview ? options : { ...options, omitted: undefined })
    setIndex(i)
    void execute({ jobs, note: instruction.trim(), batch: options, preview })
  }

  async function execute(request: Request) {
    if (controller.current) return
    const { jobs, note } = request
    const { action } = jobs[0]
    const abort = new AbortController()
    controller.current = abort
    setPending(undefined)
    setHelper(true)
    setError('')
    setPaused(false)
    if (!request.retake && !request.preview) setInstruction('')
    onBusy(true)
    const provider = providerFor(current.current, action)
    const batchLabel = request.batch && scopeTitle(request.batch.scope)
    const count = jobs.reduce((n, j) => n + (j.unit ? imageIds(j.unit).length : 1), 0)
    const calls = jobs.filter((job) => !job.unit?.reuse).length
    speak(
      'user',
      (batchLabel
        ? batchLabel + ' · 补齐 ' + count + ' 项配图，预计生成 ' + calls + ' 次'
        : jobs.length > 1
          ? '批量制作 ' + jobs.length + ' 项'
          : jobs[0].label) + (note ? '\n' + note : ''),
    )
    let done = 0
    try {
      for (const job of jobs) {
        abort.signal.throwIfAborted()
        if (action === 'image') setActiveAssets(job.unit ? imageIds(job.unit) : [job.id!])
        setProgress(job.label + ' · ' + (done + 1) + ' / ' + jobs.length)
        if (job.unit?.reuse) setRender(undefined)
        else if (provider !== 'demo') {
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
            service: local ? '本机 ComfyUI' : providerLabel(provider),
            minutes,
            queued: local,
          })
        }
        const result = await perform(current.current, job, note, abort.signal)
        abort.signal.throwIfAborted()
        update(result)
        done++
        setIndex(job.index)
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
        : summary(current.current, action, jobs.at(-1)!.index, done)
      speak('assistant', (calls ? providerLabel(provider) : '本机复用') + ' · ' + report)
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
      const reason = abort.signal.aborted ? '已停止任务。' : message(err)
      const text = reason + (done ? ' 已保留前 ' + done + ' 项结果。' : '')
      setError(text)
      if (!request.retake) setInstruction(note)
      speak('assistant', text)
    } finally {
      controller.current = null
      setProgress('')
      setRender(undefined)
      setActiveAssets([])
      onBusy(false)
    }
  }
  function run(action: Action, id?: string, all = false, retake = false) {
    if (controller.current) return
    if (action === 'image' && !id) return setImageBatch(allImages)
    const project = current.current
    const i = (action === 'shots' || action === 'body') && id !== undefined ? +id : index
    if ((action === 'analyze' || action === 'shots') && !written(project)) return notify('请先完成全剧正文。')
    if (action === 'shots' && !project.assets.length) return notify('请先分析剧本，建立制作资产库。')
    const jobs = steps(project, action, i, id, all)
    if (!jobs.length) return notify('当前没有待制作的内容。')
    const provider = providerFor(project, action)
    if (action === 'image' || action === 'video') {
      // The media row names the affected service and offers the correct remedy.
      if (!mediaReady(mediaAgent(project, action), action, connections)) return settings()
      if (action === 'video' && provider === 'comfyui') {
        // Check the whole selection before queueing the first local task.
        const requested = new Set(jobs.map((job) => job.id))
        const tooLong = project.episodes[i].shots.findIndex(
          (shot) => requested.has(shot.id) && shot.seconds > 5,
        )
        if (tooLong >= 0)
          return notify(`ComfyUI 单镜最长 5 秒，请在「编辑分镜」中将第 ${tooLong + 1} 个镜头改为 3 至 5 秒。`)
      }
    } else if (provider === 'comfyui' || invalidOptions(provider, optionsFor(project, action), connections)) {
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
      warning = '将替换本集分镜及其已有视频，请先导出需要保留的片段。'
    if (action === 'video')
      warning =
        (id ? '将按所选镜头生成视频，替换这个镜头的已有片段。' : '只制作本集尚未生成视频的镜头。') +
        (provider === 'gemini'
          ? '视频按横竖方向输出 16:9 或 9:16。生成请求和结果会保存在 Google 服务端，制作完成后下载到本机。'
          : provider === 'demo'
            ? '离线预演会用分镜、角色与场景制作动态样片。'
            : '')
    if (action === 'video' && oldShots)
      warning = '正文已修改，当前分镜来自旧稿。确认后将沿用旧分镜。' + warning
    if (retake && action === 'image') warning = '已应用设计描述。确认后将生成这张图片，生成成功后替换原图。'
    const request = { jobs, note: retake ? '' : instruction.trim(), warning, retake }
    if (warning || jobs.length > 1 || provider !== 'demo') setPending(request)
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
    if (tab === 'shots' && p.assets.length)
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
                共 {episode.shots.length} 个镜头，{videos} 个待生成视频
              </small>
              {oldShots && <small className="warn">本集正文已经修改，请先核对分镜。</small>}
              {!!videos && button('生成本集视频', () => run('video'), !oldShots)}
              {videos < episode.shots.length && button('进入剪辑', () => go('edit'), !videos)}
              {button('重新拆分本集', () => run('shots'), oldShots)}
            </>
          )}
          {missingShots > 1 && button('补齐全部分镜', () => run('shots', undefined, true))}
        </>
      )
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
      <aside className="tools">
        {panels.map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => go(id)}
            title={label}
            aria-label={label}
            className={tab === id ? 'on' : ''}
          >
            <Icon />
            <span>{id === 'assets' ? '资产' : label}</span>
          </button>
        ))}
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
            <small>{saved}</small>
          </div>
          <div className="row">
            <button className="soft" disabled={busy} onClick={settings}>
              <Workflow size={16} />
              助手分工
            </button>
            <button className="icon-btn" aria-label="切换创作助手" onClick={() => setHelper(!helper)}>
              <PanelRight />
            </button>
          </div>
        </div>
        {p.stale && <div className="notice">剧本有变动，请检查现有资产和分镜是否需要更新。</div>}
        {saved === '未保存' && (
          <div className="notice row spread">
            保存失败，请先备份当前进度。
            <button className="btn" disabled={busy} onClick={duplicate}>
              另存为副本
            </button>
          </div>
        )}
        <div className="work-area">
          {tab === 'script' ? (
            <ScriptEditor {...{ p, index, setIndex, update, busy, outline, setOutline }} />
          ) : (
            <Production
              assetView={assetView}
              setAssetView={setAssetView}
              openBatch={() => setImageBatch(assetView)}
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
      </div>
      {helper && (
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
            {p.messages.map(
              (m, i) =>
                (!m.thread || m.thread === thread) && (
                  <Bubble key={i} item={m} busy={busy} review={() => setReview(i)} />
                ),
            )}
            {busy ? (
              <div className="stack choices">
                <span className="row">
                  <LoaderCircle size={16} className="spin" />
                  {progress}
                </span>
                {render && <RenderTime {...render} />}
                <button className="btn" onClick={() => controller.current?.abort()}>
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
              change={(settings) => update(settings)}
              connections={connections}
              configure={configure}
              scope="project"
              saveFailed={saved === '未保存'}
            />
            <small>
              在「分镜」中调整镜头时长。批量制作只补齐缺失素材，替换已有素材请单独点「重新生成」。
            </small>
            <button className="primary" onClick={() => setModal(null)}>
              完成
            </button>
          </div>
        </Modal>
      )}
      {visible && modal === 'portrait' && (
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
      {visible && imageBatch && (
        <ImageBatch
          p={p}
          initial={imageBatch}
          index={index}
          model={mediaSummary(mediaAgents.image, 'image', connections)}
          notice={
            mediaAgents.image.provider === 'demo'
              ? '使用离线预演，不调用模型。'
              : submissionNotice('image', mediaAgents.image.provider, connections, mediaAgents.image.model)
          }
          ready={mediaReady(mediaAgents.image, 'image', connections)}
          instruction={instruction.trim()}
          setup={() => {
            setImageBatch(undefined)
            settings()
          }}
          close={() => setImageBatch(undefined)}
          start={startImages}
        />
      )}
      {visible && samples.length > 0 && (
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
        <Modal
          title={pending.jobs[0].action === 'video' ? '确认生成视频' : '确认制作'}
          close={() => setPending(undefined)}
        >
          <div className="stack">
            <strong>
              {!pendingMedia && providerLabel(pendingProvider) + ' · '}
              {pending.jobs[0].label}
              {pending.jobs.length > 1 ? ' 等 ' + pending.jobs.length + ' 项' : ''}
            </strong>
            {pendingModel && <small>{pendingModel}</small>}
            {pending.warning && <p>{pending.warning}</p>}
            {pendingProvider !== 'demo' && (
              <small className="warn">
                {submissionNotice(
                  pending.jobs[0].action,
                  pendingProvider,
                  connections,
                  mediaAgents.image.model,
                )}
              </small>
            )}
            <button className="primary" onClick={() => void execute(pending)}>
              确认生成
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
