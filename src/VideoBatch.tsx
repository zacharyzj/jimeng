import { useEffect, useRef, useState } from 'react'
import { Clapperboard, Film, Layers, ArrowRight, LoaderCircle } from 'lucide-react'
import { Modal } from './ui.tsx'
import { api, message, type Connections, type ApiSection } from './api.ts'
import { CloudTasks, useCloudTasks } from './CloudTasks.tsx'
import { resumable } from './cloudVideo.ts'
import {
  comfyVideoIssue,
  mediaAgent,
  mediaReady,
  mediaSummary,
  wan14Model,
  wanAcceleration,
  supportsLightX2V,
} from './media.ts'
import { frameReferences, needsAutoFrame } from './autoFrame.ts'
import { videoContext } from './shotDesign.ts'
import { canReview } from './videoReview.ts'
import { labels } from './project.ts'
import { isPreview } from './videoSource.ts'
import { planVideos, videoJob, videoStats, clipLabel, type VideoRange } from './videoPlan.ts'
import type { Project, ComfyStatus } from './types.ts'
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
  submit: (jobs: Step[], note: string) => void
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
  const [vision, setVision] = useState(true)
  const [previewFrame, setPreviewFrame] = useState(false)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [error, fail] = useState('')
  const projectAgent = mediaAgent(p, 'video')
  const local = projectAgent.provider === 'comfyui'
  const custom = projectAgent.provider === 'customVideo'
  const settings = connections?.media?.customVideo?.settings
  const tasks = useCloudTasks(p, custom, settings)
  const imageInput = custom && settings?.mode === 'image'
  const i2v = supportsLightX2V(projectAgent)
  const demo = projectAgent.provider === 'demo'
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
  const accelerated = i2v
    ? chosen.filter(({ shot }) => wanAcceleration(projectAgent, 'video', shot).lightx2v).length
    : 0
  const mixed = accelerated > 0 && accelerated < count
  // Only require LoRAs if at least one selected job actually needs them.
  const agent = i2v && count ? { ...projectAgent, lightx2v: accelerated > 0 } : projectAgent
  const replacing = chosen.filter((item) => isPreview(item.shot)).length
  const retaking = chosen.some(({ shot }) => shot.video && !isPreview(shot))
  const fixed = initial.retake || retaking
  const saved = chosen.filter((item) => tasks.records.has(item.shot.id))
  const fresh = chosen.filter((item) => !tasks.records.has(item.shot.id))
  const waiting = saved.filter((item) => resumable(tasks.records.get(item.shot.id)!))
  const locked = tasks.loading || tasks.busy || saved.length !== waiting.length
  const missingFrames = imageInput && fresh.some(({ shot }) => !shot.firstFrame)
  const invalidLength =
    custom &&
    fresh.some(({ shot }) => !Number.isInteger(shot.seconds) || shot.seconds < 3 || shot.seconds > 15)
  const focus = (local || custom) && count === 1 ? fresh[0] : undefined
  const motion = focus ? (notes[focus.shot.id] ?? initialNote) : initialNote
  const note = motion.trim()
  const frames = local ? chosen.filter(({ shot }) => needsAutoFrame(p, shot, note)).length : 0
  const previewable = local && !!focus && (!focus.shot.firstFrame || focus.shot.autoFrameKey !== undefined)
  const context = focus && frames ? videoContext(p, focus.shot, focus.index, note) : undefined
  const refs = context ? frameReferences(context.shot, context.designs) : []
  const stale = chosen.some(({ index: i }) => p.episodes[i].shotSource !== p.episodes[i].body)
  const state = connections?.media?.comfyui
  const unavailable = !mediaReady(agent, 'video', connections)
  const noKlein = frames > 0 && !state?.images?.['flux-2-klein-4b']?.ready
  const start14 = i2v && state?.canStart14
  const canStart = local && (state?.canStart || start14) && unavailable
  const single = range === 'shots'
  const duration = chosen.reduce(
    (sum, { shot }) =>
      sum + (custom ? (tasks.records.get(shot.id)?.seconds ?? Math.max(4, shot.seconds)) : shot.seconds),
    0,
  )
  function start(items: typeof chosen) {
    submit(
      items.map((item) => ({
        ...videoJob(item),
        cloudJob: tasks.records.get(item.shot.id),
        vision: !demo && canReview(p) && vision,
        previewFrame: previewable && previewFrame,
      })),
      items === waiting ? '' : note,
    )
  }
  const already = demo ? total.finished + total.previews : total.finished
  const counts = p.episodes.map((ep) => videoStats(ep.shots))
  function changeEpisode(i: number) {
    chooseEpisode(i)
    const ep = p.episodes[i]
    const first = ep.shots.find((s) => !s.video || (!demo && isPreview(s)))
    select(new Set(first ? [first.id] : []))
  }
  async function startLocal() {
    if (!connections || starting) return
    fail('')
    setStarting(true)
    try {
      const result = await api<ComfyStatus>('start-comfy', start14 ? { model: wan14Model.id } : {})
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
            {mixed
              ? 'ComfyUI 本机 · ' + wan14Model.label + ' · ' + (agent.resolution || '480p') + ' · 按镜头采样'
              : mediaSummary(agent, 'video', connections)}
          </strong>
          {i2v && count > 0 && (
            <small>
              LightX2V 加速 4 步 · {accelerated} 镜　标准 20 步 · {count - accelerated} 镜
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
              {!demo && (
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
                    {tasks.records.has(shot.id) ? '已关联任务' : clipLabel(shot)} · {shot.seconds} 秒
                    {i2v &&
                      (wanAcceleration(projectAgent, 'video', shot).lightx2v
                        ? ' · 加速 4 步'
                        : ' · 标准 20 步')}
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
          {!demo && count > 0 && (
            <>
              {previewable && (
                <label>
                  <input
                    type="checkbox"
                    checked={previewFrame}
                    onChange={(e) => setPreviewFrame(e.target.checked)}
                  />
                  先看首帧 · 可重画，确认后才提交 Wan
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
              <small>成片后在本机自动抽取 12 帧，检查时长、黑屏、停滞和异常变化。</small>
              {canReview(p) && (
                <label>
                  <input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />
                  导演看图复核 · 向 {labels[p.agents.director]}{' '}
                  发送每镜一张抽帧联图和动作提示词，检查脸、步态和穿模，可能消耗额度
                </label>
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
            </div>
          )}
          {local && count > 0 && (
            <div className="vb-work">
              <span>自动合成 {frames} 张首帧</span>
              <span>沿用 {count - frames} 张首帧</span>
              <ArrowRight size={14} />
              <b>
                {i2v ? 'Wan A14B' : 'Wan 5B'} 生成 {count} 镜
              </b>
            </div>
          )}
          {custom && fresh.some(({ shot }) => shot.seconds === 3) && (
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
              Wan 支持 3 至 5 秒。将跳过 {blocked[0].label} 等 {blocked.length}{' '}
              个时长不符的镜头，请在「编辑镜头」调整。
            </small>
          )}
          {!count && <small>当前没有可提交的镜头。已有正式视频请在镜头详情单独重新生成。</small>}
          {count > 0 && (unavailable || noKlein) && (
            <small className="warn">
              {canStart && !start14
                ? '本机 ComfyUI 尚未启动。启动后请核对任务，再确认生成。'
                : unavailable
                  ? local
                    ? comfyVideoIssue(state, agent.model, agent.lightx2v)
                    : custom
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
            {local && <small>本机依次渲染，每镜完成后保存，可随时停止。</small>}
            {custom && !tasks.loading && (
              <small>
                新提交 {fresh.length} 镜 · 可续查 {waiting.length} 镜{locked && ' · 请核对原任务'}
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
                {starting ? '正在启动…' : start14 ? '启动 14B 服务' : '启动本机 ComfyUI'}
              </button>
            ) : (
              <button className="btn" onClick={() => configure(custom ? 'videoApi' : undefined)}>
                检查接入
              </button>
            )
          ) : (
            <button
              className="primary"
              disabled={!count || starting || locked || missingFrames || invalidLength}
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
