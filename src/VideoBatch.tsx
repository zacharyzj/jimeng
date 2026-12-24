import { voiceIssue } from './shotTimeline.ts'
import { plannedModel } from './localTake.ts'
import { hasVisibleSpeech, previousMotion, soundIssue } from './wanSound.ts'
import { useEffect, useRef, useState } from 'react'
import { Clapperboard, Film, Layers, ArrowRight, LoaderCircle } from 'lucide-react'
import { Modal } from './ui.tsx'
import { api, message, type Connections, type ApiSection } from './api.ts'
import { CloudTasks, useCloudTasks } from './CloudTasks.tsx'
import { resumable } from './cloudVideo.ts'
import {
  comfyVideoIssue,
  comfyVideoStatus,
  h3Inputs,
  h3AudioStatus,
  h3Model,
  shotVideoAgent,
  shotTier,
  mediaReady,
  mediaSummary,
  wanLabel,
  wanSoundModel,
  wan14Model,
  supportsLightX2V,
} from './media.ts'
import { frameReferences, needsAutoFrame } from './autoFrame.ts'
import { videoContext } from './shotDesign.ts'
import { canReview } from './videoReview.ts'
import { labels } from './project.ts'
import { isPreview } from './videoSource.ts'
import { planVideos, videoJob, videoStats, clipLabel, type VideoRange } from './videoPlan.ts'
import type { Project, ComfyStatus, Shot } from './types.ts'
import type { Step } from './generate.ts'
import './videoBatch.css'

export type VideoStart = { index: number; id?: string; retake?: boolean; replace?: boolean }
type Props = {
  p: Project
  initial: VideoStart
  note: string
  selected: number
  connections?: Connections
  refresh: (value: Connections) => void
  configure: (section?: ApiSection) => void
  close: () => void
  submit: (
    jobs: Step[],
    note: string,
    options?: Pick<Project, 'wanRouting' | 'wanRework' | 'routeH3Action' | 'h3Audio' | 'h3Continuity'>,
  ) => void
}
const ranges = [
  ['shots', '按镜头生成', Clapperboard],
  ['episode', '按集生成', Film],
  ['all', '全部生成', Layers],
] as const

export function VideoBatch({
  p,
  initial,
  note: initialNote,
  selected,
  connections,
  refresh,
  configure,
  close,
  submit,
}: Props) {
  const [range, switchRange] = useState<VideoRange>(initial.id ? 'shots' : 'episode')
  const [index, chooseEpisode] = useState(initial.index)
  const [previews, setPreviews] = useState(true)
  const [missing, setMissing] = useState(!initial.replace)
  const [starting, setStarting] = useState(false)
  const [seedMode, setSeedMode] = useState('random')
  const [seed, setSeed] = useState('')
  const [allowH3, setAllowH3] = useState(!!p.routeH3Action)
  const [continueH3, setContinueH3] = useState(p.h3Continuity !== false)
  const [guideH3, setGuideH3] = useState(p.h3Audio !== false)
  const [routing, setRouting] = useState(!!p.wanRouting)
  const [autoRework, setAutoRework] = useState(p.wanRework !== false)
  const [vision, setVision] = useState(true)
  const [checkFrame, setCheckFrame] = useState(true)
  const [autoTiming, setAutoTiming] = useState(
    () => p.episodes[initial.index]?.shots.find((s) => s.id === initial.id)?.autoTiming !== false,
  )
  const [previewFrame, setPreviewFrame] = useState(false)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [error, fail] = useState('')
  const configured = (s?: Shot) => shotVideoAgent(p, s)
  const settings = connections?.media?.customVideo?.settings
  const shots = p.episodes[index].shots
  const [ids, select] = useState(
    () => new Set([initial.id ?? shots[selected]?.id ?? shots[0]?.id].filter(Boolean)),
  )
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (range === 'shots') list.current?.querySelector('.picked')?.scrollIntoView({ block: 'nearest' })
  }, [range, index])
  const { items, chosen, blocked, emptyEpisodes } = planVideos(p, {
    index,
    range,
    selected: ids,
    retakeId: initial.id,
    missing: range === 'shots' || missing,
    previews: range === 'shots' || previews,
  })
  const total = videoStats(items.map((item) => item.shot))
  const count = chosen.length
  const projectAgent = configured(
    chosen[0]?.shot ?? blocked[0]?.shot ?? items.find(({ shot }) => shot.id === initial.id)?.shot,
  )
  const selectedAgents = chosen.length ? chosen.map((item) => configured(item.shot)) : [projectAgent]
  const local = selectedAgents.some((a) => a.provider === 'comfyui')
  const custom = selectedAgents.some((a) => a.provider === 'customVideo')
  const demo = selectedAgents.every((a) => a.provider === 'demo')
  const cloudItems = chosen.filter(({ shot }) => configured(shot).provider === 'customVideo')
  const localItems = chosen.filter(({ shot }) => configured(shot).provider === 'comfyui')
  const tasks = useCloudTasks(p, custom, settings)
  const imageInput = custom && settings?.mode === 'image'
  const i2vCount = localItems.filter(({ shot }) => supportsLightX2V(configured(shot))).length
  const i2v = i2vCount > 0
  const s2v = localItems.some(({ shot }) => configured(shot).model === wanSoundModel.id)
  const h3 = local && selectedAgents.every((a) => a.provider === 'comfyui' && a.model === h3Model.id)
  const tiered = !!p.mediaAgents?.premiumVideo
  const groups = new Map<string, number>()
  if (tiered)
    for (const { shot } of chosen) {
      const key =
        (shotTier(shot) === 'premium' ? '精品' : '常规') +
        ' · ' +
        mediaSummary(configured(shot), 'video', connections)
      groups.set(key, (groups.get(key) ?? 0) + 1)
    }
  const multi = groups.size > 1
  const localName = h3 ? 'MiniMax H3' : multi ? '本机模型' : 'Wan'
  const accelerated = localItems.filter(({ shot }) => configured(shot).lightx2v).length
  const mixed = accelerated > 0 && accelerated < i2vCount
  const agent = projectAgent
  const replacing = chosen.filter((item) => isPreview(item.shot)).length
  const retaking = chosen.some(({ shot }) => shot.video && !isPreview(shot))
  const fixed = initial.retake || retaking
  const saved = cloudItems.filter((item) => tasks.records.has(item.shot.id))
  const fresh = chosen.filter(
    ({ shot }) => configured(shot).provider !== 'customVideo' || !tasks.records.has(shot.id),
  )
  const cloudFresh = cloudItems.filter((item) => !tasks.records.has(item.shot.id))
  const frameMetrics = !!connections?.media?.frameInspector
  const visualDirector = canReview(p) && vision
  const canCheckFrame = frameMetrics || visualDirector
  const frameCheck = canCheckFrame && checkFrame
  function usesFrame({ shot }: (typeof chosen)[number]) {
    if (shot.pendingRun) return false
    const { provider } = configured(shot)
    return (
      provider === 'comfyui' ||
      (provider === 'customVideo' && imageInput && !tasks.loading && !tasks.records.has(shot.id))
    )
  }
  const frameCount = chosen.filter(usesFrame).length
  const waiting = saved.filter((item) => resumable(tasks.records.get(item.shot.id)!))
  const locked = tasks.loading || tasks.busy || saved.length !== waiting.length
  const missingFrames = imageInput && cloudFresh.some(({ shot }) => !shot.firstFrame)
  const invalidLength =
    custom &&
    cloudFresh.some(({ shot }) => !Number.isInteger(shot.seconds) || shot.seconds < 3 || shot.seconds > 15)
  const focus = (local || custom) && count === 1 ? fresh[0] : undefined
  const motion = focus ? (notes[focus.shot.id] ?? initialNote) : initialNote
  const note = motion.trim()
  const frames = local ? localItems.filter(({ shot }) => needsAutoFrame(p, shot, note)).length : 0
  const previewable = local && !!focus && (!focus.shot.firstFrame || focus.shot.autoFrameKey !== undefined)
  const context = focus && frames ? videoContext(p, focus.shot, focus.index, note) : undefined
  const refs = context ? frameReferences(context.shot, context.designs) : []
  const stale = chosen.some(({ index: i }) => p.episodes[i].shotSource !== p.episodes[i].body)
  const state = connections?.media?.comfyui
  const durable = !!(local && state?.localRuns)
  function modelFor(s: Shot) {
    const profile = configured(s)
    if (tiered || s.tierOverride || profile.provider !== 'comfyui') return profile.model
    if (
      h3 ||
      !durable ||
      !routing ||
      s.s2v?.pose ||
      s.s2v?.continuity === 'previous' ||
      s.lightx2v !== undefined
    )
      return projectAgent.model
    const id = plannedModel(
      s,
      allowH3 &&
        !!state?.videos?.[h3Model.id]?.ready &&
        h3Model.resolutions.some((r) => r === (projectAgent.resolution || '480p')),
    )
    const status = comfyVideoStatus(state, id)
    if (id === wanSoundModel.id && projectAgent.resolution === '720p') return projectAgent.model
    if (
      !status?.ready ||
      (id === wan14Model.id && (!state?.lightx2v?.ready || (s.wanEndFrame && !state.lightx2v.firstLast)))
    )
      return projectAgent.model
    return id
  }
  const speechShots = localItems.filter((item) => modelFor(item.shot) === wanSoundModel.id)
  const h3Status = state?.videos?.[h3Model.id]
  const h3Shots = localItems.filter(({ shot }) => local && modelFor(shot) === h3Model.id && !shot.pendingRun)
  const h3Voices = new Set(
    h3Shots.filter(({ shot }) => hasVisibleSpeech(shot) && !!shot.dubbing?.audio?.size),
  )
  const canGuideH3 = !!(h3Status?.ready && h3Status.h3Audio && h3Voices.size)
  const sendH3 = canGuideH3 && guideH3
  const issue = chosen
    .map(({ shot, label }) => {
      const error = shot.pendingRun
        ? count > 1 && configured(shot).provider === 'comfyui'
          ? ''
          : '请先找回上次渲染。'
        : configured(shot).provider === 'comfyui'
          ? voiceIssue(p, shot)
          : ''
      return error && label + ' · ' + error
    })
    .find(Boolean)
  const blockedSeed =
    durable &&
    ((seedMode === 'repeat' && localItems.some(({ shot }) => !shot.renderRun)) ||
      (seedMode === 'fixed' && (!/^\d+$/.test(seed) || !Number.isSafeInteger(Number(seed)))))
  const blockedControl = local
    ? chosen
        .map(({ shot, label, index, pos }) => {
          if (
            configured(shot).provider !== 'comfyui' ||
            modelFor(shot) !== wanSoundModel.id ||
            (count > 1 && shot.pendingRun)
          )
            return ''
          const issue = soundIssue(shot, p.ratio, state?.videos?.[wanSoundModel.id]?.wanDeltas)
          if (issue) return label + ' · ' + issue
          if (
            count === 1 &&
            shot.s2v?.continuity === 'previous' &&
            !previousMotion(shot, p.episodes[index].shots[pos - 1]) &&
            !chosen.some((c) => c.index === index && c.pos === pos - 1)
          )
            return label + ' · 请先生成上一镜。'
          return ''
        })
        .find(Boolean)
    : undefined
  const missingEndNode = localItems.some(({ shot }) => {
    const a = configured(shot)
    return (
      supportsLightX2V(a) &&
      shot.wanEndFrame &&
      (a.lightx2v ? state?.lightx2v : state?.videos?.[wan14Model.id])?.firstLast === false
    )
  })
  const missingAgent = selectedAgents.find((a) => !mediaReady(a, 'video', connections))
  const unavailable = !!missingAgent || missingEndNode
  const failing = missingAgent ?? agent
  const noKlein = frames > 0 && !state?.images?.['flux-2-klein-4b']?.ready
  const start14 = supportsLightX2V(failing) && state?.canStart14
  const startSound = failing.model === wanSoundModel.id && state?.canStartSound
  const startH3 = failing.model === h3Model.id
  const canStart =
    failing.provider === 'comfyui' &&
    (startH3 ? state?.canStartH3 : state?.canStart || start14 || startSound) &&
    unavailable
  const single = range === 'shots'
  const duration = chosen.reduce(
    (sum, { shot }) =>
      sum +
      (configured(shot).provider === 'customVideo'
        ? (tasks.records.get(shot.id)?.seconds ?? Math.max(4, shot.seconds))
        : shot.seconds),
    0,
  )
  function start(items: typeof chosen) {
    submit(
      items.map((item) => {
        const { provider } = configured(item.shot)
        const onDevice = provider === 'comfyui'
        const durableJob = durable && onDevice
        return {
          ...videoJob(item),
          cloudJob: provider === 'customVideo' ? tasks.records.get(item.shot.id) : undefined,
          durable: durableJob,
          localModel: durableJob ? modelFor(item.shot) : undefined,
          h3Audio: onDevice && modelFor(item.shot) === h3Model.id ? sendH3 && h3Voices.has(item) : undefined,
          h3Continuity: onDevice && modelFor(item.shot) === h3Model.id && continueH3,
          autoRework:
            durableJob &&
            ((vision && canReview(p)) || (autoTiming && hasVisibleSpeech(item.shot))) &&
            autoRework,
          localSeed:
            durableJob && seedMode !== 'random'
              ? seedMode === 'repeat'
                ? item.shot.renderRun?.seed
                : Number(seed)
              : undefined,
          vision: provider !== 'demo' && visualDirector,
          frameCheck: frameCheck && usesFrame(item),
          frameMetrics,
          autoTiming,
          previewFrame: previewable && previewFrame,
        }
      }),
      items === waiting ? '' : note,
      durable || canGuideH3
        ? {
            ...(durable ? { wanRouting: routing, wanRework: autoRework, routeH3Action: allowH3 } : {}),
            ...(h3Shots.length ? { h3Continuity: continueH3 } : {}),
            ...(canGuideH3 ? { h3Audio: guideH3 } : {}),
          }
        : undefined,
    )
  }
  const already =
    total.finished +
    items.filter(({ shot }) => isPreview(shot) && configured(shot).provider === 'demo').length
  const counts = p.episodes.map((ep) => videoStats(ep.shots))
  function changeEpisode(i: number) {
    chooseEpisode(i)
    const ep = p.episodes[i]
    const first = ep.shots.find((s) => !s.video || (configured(s).provider !== 'demo' && isPreview(s)))
    select(new Set(first ? [first.id] : []))
  }
  async function startLocal() {
    if (!connections || starting) return
    fail('')
    setStarting(true)
    try {
      const result = await api<ComfyStatus>(
        'start-comfy',
        startH3
          ? { h3: true }
          : start14
            ? { model: wan14Model.id }
            : startSound
              ? { model: wanSoundModel.id }
              : {},
      )
      refresh({ ...connections, media: { ...connections.media, comfyui: result } })
    } catch (e) {
      fail(message(e))
    } finally {
      setStarting(false)
    }
  }
  return (
    <Modal wide title={demo ? '确认离线预演' : '确认生成视频'} close={close}>
      <div className="vb">
        <div className={'vb-info' + (demo ? ' vb-preview' : '')}>
          <strong>
            {multi
              ? '按镜头分级生成'
              : mixed
                ? 'ComfyUI 本机 · ' +
                  wan14Model.label +
                  ' · ' +
                  (agent.resolution || '480p') +
                  ' · 按镜头采样'
                : mediaSummary(agent, 'video', connections)}
          </strong>
          {[...groups].map(([summary, n]) => (
            <small key={summary}>
              {summary} × {n} 镜
            </small>
          ))}
          {multi && selectedAgents.some((a) => a.provider === 'gemini') && (
            <small className="warn">所选 Gemini 镜头将向 Google 发送提示词和参考素材，可能产生费用。</small>
          )}
          {multi && selectedAgents.some((a) => a.provider === 'demo') && (
            <small>离线预演仅供查看节奏，不会覆盖正式视频。</small>
          )}
          {i2v && count > 0 && (
            <small>
              LightX2V 加速 4 步 · {accelerated} 镜　标准 20 步 · {i2vCount - accelerated} 镜
            </small>
          )}
          {demo ? (
            <small>使用简笔人物和背景推拉，供检查分镜节奏。不会调用 AI 视频模型，也不会覆盖正式视频。</small>
          ) : custom ? (
            <small>
              {settings && (
                <>
                  新任务将向 {new URL(settings.url).host} 发送提示词
                  {imageInput
                    ? settings.protocol === 'ark'
                      ? '及本机首帧'
                      : '及已上传的首帧链接'
                    : '，不发送图片'}
                  ，可能产生费用。每镜完成后保存。
                </>
              )}
              <button className="media-connect" type="button" onClick={() => configure('videoApi')}>
                配置视频 API
              </button>
            </small>
          ) : multi ? (
            local && <small>本机镜头优先使用已保存的首帧，缺少首帧时由 FLUX.2 Klein 4B 合成。</small>
          ) : h3 ? (
            <small>{h3Inputs}优先使用分镜中已保存的首帧。缺少首帧时，先用 FLUX.2 Klein 4B 合成。</small>
          ) : local ? (
            <small>
              本机 ComfyUI · {i2v && 'A14B 仅支持图生视频。'}优先使用分镜首帧或手动指定的首帧。其余镜头由
              FLUX.2 Klein 4B 结合分镜、角色和场景合成首帧，再交给 Wan 生成无声视频。
            </small>
          ) : (
            <small>
              将发送提示词和参考素材给 Google，可能产生费用。视频按横竖方向输出 16:9 或
              9:16，并保存到服务端后下载。
            </small>
          )}
        </div>
        {!fixed && (
          <div className="vb-tabs" role="group" aria-label="视频生成范围">
            {ranges.map(([key, label, Icon]) => (
              <button
                key={key}
                aria-pressed={range === key}
                onClick={() => {
                  switchRange(key)
                  setMissing(true)
                  setPreviews(true)
                }}
              >
                <Icon size={16} />
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="row spread wrap">
          {range !== 'all' && !fixed ? (
            <select
              aria-label="生成集数"
              value={index + 1}
              onChange={(e) => changeEpisode(+e.target.value - 1)}
            >
              {p.episodes.map((ep, i) => (
                <option key={i} value={i + 1}>
                  第 {i + 1} 集 · {ep.shots.length} 镜头 · {ep.title}
                </option>
              ))}
            </select>
          ) : (
            <b>
              {fixed
                ? chosen[0]?.label + (initial.retake ? ' · 使用返工建议' : ' · 单镜重拍')
                : '全剧 · ' + p.episodes.length + ' 集'}
            </b>
          )}
          {!single && (
            <div className="row wrap">
              <label>
                <input type="checkbox" checked={missing} onChange={(e) => setMissing(e.target.checked)} />
                补齐缺失视频
              </label>
              {items.some(({ shot }) => configured(shot).provider !== 'demo') && (
                <label>
                  <input type="checkbox" checked={previews} onChange={(e) => setPreviews(e.target.checked)} />
                  替换离线预演
                </label>
              )}
            </div>
          )}
        </div>
        {fixed ? (
          <small>
            {chosen[0]?.shot.scene} · {chosen[0]?.shot.videoPrompt || chosen[0]?.shot.description}
          </small>
        ) : single ? (
          <div className="vb-list" ref={list} key={index}>
            {items.map(({ shot, pos }) => {
              const profile = configured(shot)
              const demo = profile.provider === 'demo'
              const disabled =
                !!shot.video &&
                (isPreview(shot) ? demo && initial.id !== shot.id : demo || initial.id !== shot.id)
              return (
                <label key={shot.id} className={ids.has(shot.id) && !disabled ? 'picked' : ''}>
                  <input
                    type="checkbox"
                    aria-label={'镜头 ' + (pos + 1)}
                    disabled={disabled}
                    checked={!disabled && ids.has(shot.id)}
                    onChange={(e) => {
                      const updated = new Set(ids)
                      if (e.target.checked) updated.add(shot.id)
                      else updated.delete(shot.id)
                      select(updated)
                    }}
                  />
                  <b>镜头 {String(pos + 1).padStart(2, '0')}</b>
                  <span title={shot.description}>
                    {shot.scene} · {shot.description}
                  </span>
                  <small>
                    {tiered && (shotTier(shot) === 'premium' ? '精品 · ' : '常规 · ')}
                    {profile.provider === 'customVideo' && tasks.records.has(shot.id)
                      ? '已关联任务'
                      : clipLabel(shot)}{' '}
                    · {shot.seconds} 秒{supportsLightX2V(profile) && shot.wanEndFrame && ' · 首尾帧'}
                    {supportsLightX2V(profile) && (profile.lightx2v ? ' · 加速 4 步' : ' · 标准 20 步')}
                  </small>
                </label>
              )
            })}
            {!items.length && <p>本集还没有分镜。</p>}
          </div>
        ) : range === 'all' ? (
          <div className="vb-list">
            {p.episodes.map((ep, i) => (
              <div key={i}>
                <b>第 {i + 1} 集</b>
                <span>{ep.title}</span>
                <small>
                  {ep.shots.length
                    ? '待生成 ' +
                      counts[i].missing +
                      ' · 预演 ' +
                      counts[i].previews +
                      ' · 正式 ' +
                      counts[i].finished
                    : '尚无分镜'}
                </small>
              </div>
            ))}
          </div>
        ) : (
          <div className="vb-counts">
            <span>
              待生成 <b>{total.missing}</b>
            </span>
            <span>
              离线预演 <b>{total.previews}</b>
            </span>
            <span>
              正式视频 <b>{total.finished}</b>
            </span>
          </div>
        )}
        {custom && <CloudTasks tasks={tasks} selected={saved} ready={!unavailable} />}
        {focus && (
          <div className="vb-action">
            <label htmlFor="director-action">
              本镜动作与运镜要求 <small>可选</small>
            </label>
            <textarea
              id="director-action"
              rows={2}
              value={motion}
              onChange={(e) => setNotes({ ...notes, [focus.shot.id]: e.target.value })}
              placeholder="例如，人物向前迈三步，双脚交替落地，镜头保持全身入画。"
            />
          </div>
        )}
        <div className="vb-detail">
          {issue && <small className="warn">{issue}</small>}
          {!demo && count > 0 && (
            <>
              {frameCount > 0 && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      aria-label="导演检查首帧"
                      checked={frameCheck}
                      disabled={!canCheckFrame}
                      onChange={(e) => setCheckFrame(e.target.checked)}
                    />
                    导演检查首帧 · {frameCount} 镜
                  </label>
                  <small>
                    启用后检查人脸大小、角度、光线和多人同脸。
                    {visualDirector &&
                      frameCheck &&
                      '导演看图还会检查异常眯眼、道具接触与受力，以及意外闯入前景的半截人物。'}
                    {local && '检查不合格时，本机 Klein 最多重构 2 次。'}
                    手动指定帧和云端首帧只检查，不重画。未通过的镜头不提交视频。
                  </small>
                  {frameCheck && (
                    <small>
                      {visualDirector
                        ? '本次检查会向 ' +
                          labels[p.agents.director] +
                          ' 发送首帧' +
                          (frameMetrics ? '与相关人脸局部' : '') +
                          '，可能消耗额度。'
                        : p.agents.director === 'demo'
                          ? '首帧检查仅使用本机规则，不向导演发送图片。'
                          : '仅向 ' +
                            labels[p.agents.director] +
                            ' 发送分镜文字和本机检测指标，不发送图片，可能消耗额度。'}
                    </small>
                  )}
                  {!frameMetrics && (
                    <small className={canCheckFrame ? '' : 'warn'}>
                      本机检测器未就绪，运行 <code>npm run local:keep</code> 安装。
                      {canReview(p) && (vision ? '可由导演看图检查。' : '也可开启导演看图复核。')}
                    </small>
                  )}
                </>
              )}
              {canReview(p) && (
                <label>
                  <input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />
                  导演看图复核 · 向 {labels[p.agents.director]}{' '}
                  发送抽帧联图、前镜末尾、动作与发声时码，按需发送本镜多时刻人脸局部，可能消耗额度
                </label>
              )}
              {visualDirector && (
                <small>
                  成片复核会区分自然眨眼和异常眯眼，检查五官漂移、步态、穿模、道具受力和意外闯入前景的人物。
                </small>
              )}
              {durable && (
                <>
                  {count > 1 &&
                    chosen.some(
                      (c) => c.shot.pendingRun || (!h3 && c.shot.s2v?.continuity === 'previous'),
                    ) && (
                      <small>
                        {h3
                          ? '有未找回任务的镜头会暂停，其余镜头照常生成。'
                          : '有未找回任务或指定前镜未通过的镜头会暂停，其余镜头照常生成。'}
                      </small>
                    )}
                  <label>
                    本机种子
                    <select
                      aria-label="本机种子"
                      value={seedMode}
                      onChange={(e) => setSeedMode(e.target.value)}
                    >
                      <option value="random">随机重抽</option>
                      <option value="repeat">各镜沿用上次种子</option>
                      <option value="fixed">指定同一种子</option>
                    </select>
                    {seedMode === 'fixed' && (
                      <input
                        aria-label="指定种子"
                        inputMode="numeric"
                        placeholder="非负整数"
                        value={seed}
                        onChange={(e) => setSeed(e.target.value)}
                      />
                    )}
                  </label>
                  {blockedSeed && (
                    <small className="warn">
                      {seedMode === 'repeat'
                        ? '部分旧片没有种子记录，不能精确复跑。'
                        : '请填写安全范围内的非负整数。'}
                    </small>
                  )}
                  {tiered ? (
                    <small>模型和原生画质按分级设置执行，保留单镜采样模式。</small>
                  ) : h3 ? (
                    <small>本次所有镜头固定使用 MiniMax H3。沿用种子只固定随机输入。</small>
                  ) : (
                    <label>
                      <input
                        type="checkbox"
                        checked={routing}
                        onChange={(e) => setRouting(e.target.checked)}
                      />
                      导演按镜头选用本机已就绪模型，保留单镜控制
                    </label>
                  )}
                  {!tiered && !h3 && routing && state?.videos?.[h3Model.id]?.ready && (
                    <label>
                      <input
                        type="checkbox"
                        checked={allowH3}
                        onChange={(e) => setAllowH3(e.target.checked)}
                      />
                      追逐和奔跑可用 MiniMax H3 · 保留画内对白、尾帧和骨骼镜头的 Wan 控制
                    </label>
                  )}
                  {!tiered && !h3 && routing && (
                    <small>
                      {[...new Set(chosen.map((c) => modelFor(c.shot)))]
                        .map(
                          (id) => wanLabel(id) + ' × ' + chosen.filter((c) => modelFor(c.shot) === id).length,
                        )
                        .join(' · ')}
                      。指定种子只固定随机输入。
                    </small>
                  )}
                  {((canReview(p) && vision) ||
                    (autoTiming && chosen.some(({ shot }) => hasVisibleSpeech(shot)))) && (
                    <label>
                      <input
                        type="checkbox"
                        checked={autoRework}
                        onChange={(e) => setAutoRework(e.target.checked)}
                      />
                      动作或口型明确不合格时本机最多返工一次，沿用种子，复核可能消耗额度
                    </label>
                  )}
                </>
              )}
              {blockedControl && !s2v && <small className="warn">{blockedControl}</small>}
              {h3Shots.length > 0 && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={continueH3}
                      onChange={(e) => setContinueH3(e.target.checked)}
                    />
                    同机位连续动作优先衔接前镜尾帧
                  </label>
                  <small>
                    仅用于同场景、同角色的连续镜头。保留手动首帧。换景、反打或前镜不可靠时按原分镜起镜。
                  </small>
                </>
              )}
              {h3Shots.length > 0 && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={sendH3}
                      disabled={!canGuideH3}
                      onChange={(e) => setGuideH3(e.target.checked)}
                    />
                    用画内配音引导 H3
                  </label>
                  <small>
                    本次 {h3Shots.length} 个 H3 镜头，送入画内配音 {sendH3 ? h3Voices.size : 0} 镜。
                    {!h3Status?.ready || !h3Status.h3Audio
                      ? h3AudioStatus(h3Status)
                      : !h3Voices.size
                        ? '未找到画内配音，可先到「配音与配乐」生成对白。'
                        : !sendH3
                          ? '本次仅使用首帧和文字提示。'
                          : '仅将画内对白干声送到本机，跳过旁白、配乐和环境声。'}
                    后期继续使用原音轨，可同步口型。
                  </small>
                </>
              )}
              {i2v &&
                localItems.some(({ shot }) => supportsLightX2V(configured(shot)) && shot.wanEndFrame) && (
                  <small>
                    本次{' '}
                    {
                      localItems.filter(({ shot }) => supportsLightX2V(configured(shot)) && shot.wanEndFrame)
                        .length
                    }{' '}
                    镜使用指定尾帧。其余镜头按首帧生成。
                  </small>
                )}
              {speechShots.length > 0 && (
                <>
                  <small>
                    本机 S2V · 语音驱动 {speechShots.filter((c) => hasVisibleSpeech(c.shot)).length} 镜 ·
                    骨骼控制 {speechShots.filter((c) => c.shot.s2v?.pose).length}{' '}
                    镜。仅将画内对白、姿态与接续画面传给本机 ComfyUI。无对白时不驱动嘴部。
                  </small>
                  {focus && (
                    <small>
                      {previousMotion(focus.shot, p.episodes[focus.index].shots[focus.pos - 1])
                        ? '接续上一镜末尾动作。'
                        : '本镜不传前镜参考。'}
                      {focus.shot.wanEndFrame && ' S2V 不使用 A14B 尾帧。'}
                    </small>
                  )}
                  {blockedControl && <small className="warn">{blockedControl}</small>}
                </>
              )}
              {localItems.some(
                ({ shot }) =>
                  modelFor(shot) !== h3Model.id &&
                  modelFor(shot) !== wanSoundModel.id &&
                  shot.dubbing &&
                  !shot.dubbing.narration,
              ) && (
                <small>从已有配音提取画内对白的发声和停顿时间，作为 Wan 动作提示。音频不会传给 Wan。</small>
              )}
              {previewable && (
                <label>
                  <input
                    type="checkbox"
                    checked={previewFrame}
                    onChange={(e) => setPreviewFrame(e.target.checked)}
                  />
                  先看首帧 · 可重画，确认后才提交 {localName}
                </label>
              )}
              {p.agents.director !== 'demo' &&
                (local ||
                  (imageInput && fresh.length > 0) ||
                  fresh.some((item) => !item.shot.videoPrompt?.trim())) && (
                  <small>
                    导演 · {labels[p.agents.director]}{' '}
                    根据本镜分镜、对白、风格与造型文字分别编写首帧和动作提示词。相同输入复用已有提示词，调用可能消耗额度。
                  </small>
                )}
              <small>成片后在本机自动抽取 12 或 24 帧，检查时长、黑屏、停滞和异常变化。</small>
              <label>
                <input
                  type="checkbox"
                  checked={autoTiming}
                  onChange={(e) => setAutoTiming(e.target.checked)}
                />
                导演检查口型并自动校准 · 缺少配音时等对白生成后再检查
              </label>
              {autoTiming && (
                <small>
                  导演根据配音时间安排发声前、发声中和收口后的动作。仅校准画内对白，保留原片。配音在本机分析，导演按台词与时码审查，启用看图时还会发送抽帧。调用导演可能消耗额度。
                </small>
              )}
            </>
          )}
          {focus && (local || (imageInput && focus.shot.firstFrame)) && (
            <div className="vb-refs">
              {!frames ? (
                <span>
                  <img src={focus.shot.firstFrame} alt="沿用首帧" />
                  {focus.shot.autoFrameKey
                    ? '复用已合成首帧'
                    : focus.shot.storyFirst
                      ? '使用分镜首帧'
                      : '使用手动指定首帧'}
                </span>
              ) : refs.length ? (
                refs.map((a) => (
                  <span key={a.id}>
                    <img src={a.image} alt="" />
                    {[a.name, a.variant].filter(Boolean).join(' · ')}
                  </span>
                ))
              ) : (
                <small>没有匹配的可用素材图，首帧将按分镜文字合成。需要固定造型时请先配图或指定首帧。</small>
              )}
              {i2v && focus.shot.wanEndFrame && (
                <span>
                  <img src={focus.shot.wanEndFrame} alt="指定尾帧预览" />
                  指定尾帧
                </span>
              )}
            </div>
          )}
          {local && count > 0 && (
            <div className="vb-work">
              <span>自动合成 {frames} 张首帧</span>
              <span>沿用 {localItems.length - frames} 张首帧</span>
              <ArrowRight size={14} />
              <b>
                {multi ? '按分级' : h3 ? localName : i2v ? 'Wan A14B' : s2v ? 'Wan S2V' : 'Wan 5B'} 生成{' '}
                {localItems.length} 镜
              </b>
            </div>
          )}
          {custom && cloudFresh.some(({ shot }) => shot.seconds === 3) && (
            <small className="warn">3 秒镜头按 4 秒提交并计入总时长，成功后同步镜头时长。</small>
          )}
          {missingFrames && (
            <small className="warn">图生视频需要首帧。请先在分镜中补齐首帧，或为镜头手动设置首帧。</small>
          )}
          {invalidLength && <small className="warn">请将镜头时长调整为 3 至 15 秒的整数。</small>}
          {!focus && note && !!fresh.length && <small>补充要求 · {note}</small>}
          {replacing > 0 && !demo && (
            <small>将替换 {replacing} 个离线预演。每个镜头生成成功后才替换，失败或停止会保留原片。</small>
          )}
          {!single && already > 0 && (
            <small>
              跳过 {already} 个已有{demo ? '片段' : '正式视频'}。批量任务按集号和镜头顺序执行。
            </small>
          )}
          {retaking && (
            <small className="warn">
              已明确选择重做单镜。新片生成成功后将替换原视频并移除原有口型同步结果。
            </small>
          )}
          {stale && <small className="warn">部分分镜对应的剧本已修改，将沿用现有分镜。</small>}
          {(local || imageInput) && fresh.some(({ shot }) => shot.framesOutdated) && (
            <small className="warn">部分镜头已修改，生成前请核对已保存的首帧。</small>
          )}
          {emptyEpisodes > 0 && <small>跳过 {emptyEpisodes} 集尚未制作的分镜。</small>}
          {!!blocked.length && (
            <small className="warn">
              {configured(blocked[0].shot).model === h3Model.id ? 'MiniMax H3' : 'Wan'} 支持 3 至 5 秒。将跳过{' '}
              {blocked[0].label} 等 {blocked.length} 个时长不符的镜头，请在「编辑镜头」调整。
            </small>
          )}
          {!count && <small>当前没有可提交的镜头。已有正式视频请在镜头详情单独重新生成。</small>}
          {count > 0 && (unavailable || noKlein) && (
            <small className="warn">
              {canStart && !startH3 && !start14 && !startSound
                ? '本机 ComfyUI 尚未启动。启动后请核对任务，再确认生成。'
                : unavailable
                  ? failing.provider === 'comfyui'
                    ? missingEndNode
                      ? '本机缺少首尾帧节点 WanFirstLastFrameToVideo。请更新 ComfyUI 或移除指定尾帧。'
                      : wanLabel(failing.model) +
                        ' · ' +
                        (failing.resolution || '480p') +
                        ' · ' +
                        comfyVideoIssue(state, failing.model, failing.lightx2v)
                    : failing.provider === 'customVideo'
                      ? connections?.media?.customVideo?.detail || '请先配置视频 API。'
                      : '当前视频服务不可用。'
                  : '本机 FLUX.2 Klein 4B 未就绪，无法自动合成。请补齐模型，或为缺少首帧的镜头手动设置首帧。'}
            </small>
          )}
          {accelerated > 0 && state?.videos?.[wan14Model.id]?.ready && !state.lightx2v?.ready && (
            <small className="warn">
              加速权重未就绪。可在分镜详情将本镜切换为「标准 · 20 步」，或只选择标准模式的镜头。
            </small>
          )}
          {error && <small className="warn">{error}</small>}
        </div>
        <div className="vb-footer">
          <div>
            <strong>
              本次 {count} 个镜头 · {duration} 秒
            </strong>
            {local && (
              <small>{multi ? '按镜头顺序执行' : '本机依次渲染'}，每镜完成后保存，可随时停止。</small>
            )}
            {custom && !tasks.loading && (
              <small>
                新提交 {cloudFresh.length} 镜 · 可续查 {waiting.length} 镜{locked && ' · 请核对原任务'}
              </small>
            )}
          </div>
          {!unavailable && waiting.length > 0 && waiting.length < count && (
            <button className="btn" disabled={tasks.busy} onClick={() => start(waiting)}>
              只查原任务
            </button>
          )}
          {count > 0 && (unavailable || noKlein) ? (
            canStart ? (
              <button className="primary" disabled={starting} onClick={startLocal}>
                {starting && <LoaderCircle className="spin" size={16} />}
                {starting
                  ? '正在启动…'
                  : startH3
                    ? '启动 H3 服务'
                    : start14
                      ? '启动 14B 服务'
                      : startSound
                        ? '启动 S2V 优化服务'
                        : '启动本机 ComfyUI'}
              </button>
            ) : (
              <button
                className="btn"
                onClick={() => configure(failing.provider === 'customVideo' ? 'videoApi' : undefined)}
              >
                检查接入
              </button>
            )
          ) : (
            <button
              className="primary"
              disabled={
                !count ||
                starting ||
                locked ||
                missingFrames ||
                invalidLength ||
                !!blockedControl ||
                !!issue ||
                blockedSeed
              }
              onClick={() => start(chosen)}
            >
              {demo
                ? '确认预演'
                : saved.length && !fresh.length && waiting.length
                  ? '继续查询'
                  : waiting.length
                    ? '继续并生成'
                    : '确认生成'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
