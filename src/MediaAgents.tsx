import { useState } from 'react'
import { Diamond, Film, Image } from 'lucide-react'
import type { ApiSection, Connections } from './api.ts'
import {
  comfyVideoIssue,
  customImageLabel,
  customVideoLabel,
  defaultComfyImage,
  defaultVideoAgent,
  h3Inputs,
  h3AudioStatus,
  h3Model,
  mediaChoices,
  mediaReady,
  wanSoundModel,
  wan14Model,
  wanModel,
} from './media.ts'
import { labels } from './project.ts'
import type { MediaAgent, MediaAgents as Settings, MediaKind, MediaProvider } from './types.ts'
import './shotTier.css'

type Props = {
  value: Settings
  change: (value: Settings) => void
  connections?: Connections
  configure: (section?: ApiSection) => void
  imageOnly?: boolean
  stylePreview?: boolean
}

const names = { image: '图片生成', video: '视频生成' }

function MediaRow({
  kind,
  premium,
  stylePreview,
  value,
  change,
  connections,
  configure,
}: Props & { kind: MediaKind; premium?: boolean }) {
  const style = stylePreview && kind === 'image'
  const title = premium ? '精品镜头' : names[kind]
  const split = kind === 'video' && !!value.premiumVideo
  const Icon = kind === 'image' ? Image : premium ? Diamond : Film
  const key = premium ? 'premiumVideo' : kind
  const agent = value[key] ?? value[kind]
  const { provider } = agent
  const [sizeNotice, setSizeNotice] = useState('')
  const customImage = provider === 'custom' && kind === 'image'
  const customVideo = provider === 'customVideo' && kind === 'video'
  const custom = customImage || customVideo
  const video = connections?.media?.customVideo
  const settings = video?.settings
  const localImage = provider === 'comfyui' && kind === 'image'
  const localVideo = provider === 'comfyui' && kind === 'video'
  const choices = mediaChoices(kind, connections)
  const service = choices.find((option) => option.provider === provider)
  const models = service?.models ?? []
  const model = custom
    ? models[0]?.id || ''
    : agent.model || (localImage ? defaultComfyImage : localVideo ? wanModel.id : '')
  const resolution = custom ? models[0]?.resolutions[0] || '' : agent.resolution || (localVideo ? '480p' : '')
  const i2v = localVideo && model === wan14Model.id
  const h3 = localVideo && model === h3Model.id
  const selected = models.find((option) => option.id === model)
  const sizes = selected?.resolutions ?? []
  const offline = provider === 'demo'
  const providerName =
    provider === 'comfyui'
      ? 'ComfyUI'
      : provider === 'custom'
        ? customImageLabel
        : provider === 'customVideo'
          ? customVideoLabel
          : labels[provider]
  const fallbackLabel = offline
    ? kind === 'image'
      ? style
        ? '选择服务后可选'
        : '示意图'
      : '动态分镜'
    : provider === 'gemini'
      ? '跟随服务默认'
      : 'CLI 内置模型'
  const missingModel = !!model && !selected
  const missingSize = !!resolution && !sizes.includes(resolution)
  const unavailable = !offline && !mediaReady(agent, kind, connections)
  const fast = i2v && agent.lightx2v !== false
  const boosted = connections?.media?.comfyui?.lightx2v
  const missingLocal =
    provider === 'comfyui' && selected && (!selected.status?.ready || (fast && !boosted?.ready))
  function set(next: MediaAgent) {
    const sizeChanged =
      localVideo &&
      next.provider === 'comfyui' &&
      next.model !== model &&
      next.resolution &&
      next.resolution !== resolution
    setSizeNotice(
      sizeChanged ? `此模型不支持 ${resolution}，已选 ${next.resolution}，可重新选择分辨率。` : '',
    )
    change({ ...value, [key]: next })
  }
  return (
    <div className="agent-row">
      <strong className="row">
        <Icon size={16} />
        {split ? (
          <span>
            {premium ? '精品镜头' : '常规镜头'}
            {!offline && (
              <small className="tier-status">
                {!connections ? '检测中' : unavailable ? '待接入' : '已就绪'}
              </small>
            )}
          </span>
        ) : style ? (
          '图片 Agent'
        ) : (
          title
        )}
      </strong>
      <select
        aria-label={premium ? '精品镜头服务' : title}
        value={provider}
        onChange={(e) => {
          const next = e.target.value as MediaProvider
          if (next === 'comfyui') {
            if (kind === 'video') return set(defaultVideoAgent())
            const localModels = choices.find((c) => c.provider === next)?.models ?? []
            const first = localModels.find((m) => m.status?.ready) ?? localModels[0]
            set({ provider: next, model: first?.id, resolution: first?.resolutions[0] })
          } else set({ provider: next })
        }}
      >
        {!service && (
          <option value={provider} disabled>
            {providerName} · 已保存
          </option>
        )}
        {style && (
          <option value="demo" disabled>
            选择生图服务
          </option>
        )}
        {choices
          .filter((choice) => !style || choice.provider !== 'demo')
          .map((choice) => (
            <option key={choice.provider} value={choice.provider}>
              {choice.label}
              {!choice.ready && (connections ? ' · 待接入' : ' · 检测中')}
            </option>
          ))}
      </select>
      <label>
        <small>模型</small>
        <select
          aria-label={title + '模型'}
          value={model}
          title={model || undefined}
          disabled={custom || offline || (!model && !models.length)}
          onChange={(e) => {
            const id = e.target.value
            const next = models.find((m) => m.id === id)
            set({
              provider,
              model: id || undefined,
              ...(localVideo && id === wan14Model.id ? { lightx2v: true } : {}),
              resolution: next?.resolutions.includes(resolution)
                ? resolution
                : localVideo
                  ? '480p'
                  : undefined,
            })
          }}
        >
          {custom && !model && <option value="">{service?.ready ? '服务默认' : '待配置'}</option>}
          {!custom && provider !== 'comfyui' && <option value="">{fallbackLabel}</option>}
          {missingModel && (
            <option value={model} disabled>
              {model} · 已保存
            </option>
          )}
          {models.map((m) => (
            <option key={m.id} value={m.id} title={m.id || undefined}>
              {m.label}
              {provider === 'comfyui' && !m.status?.ready && (connections ? ' · 待接入' : ' · 检测中')}
            </option>
          ))}
        </select>
      </label>
      <label>
        <small>分辨率</small>
        <select
          aria-label={title + '分辨率'}
          value={resolution}
          disabled={custom || (!resolution && !sizes.length)}
          onChange={(e) =>
            set({ ...agent, model: model || undefined, resolution: e.target.value || undefined })
          }
        >
          {!localVideo && !(customVideo && resolution) && (
            <option value="">
              {custom
                ? '跟随接口'
                : localImage
                  ? '按画幅'
                  : offline
                    ? style
                      ? '按画幅'
                      : '离线预设'
                    : !model && !sizes.length && models.some((m) => m.resolutions.length)
                      ? '先选模型'
                      : '默认'}
            </option>
          )}
          {missingSize && (
            <option value={resolution} disabled>
              {resolution} · 已保存
            </option>
          )}
          {sizes.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>
      {sizeNotice && (
        <small className="agent-note warn" role="status">
          {sizeNotice}
        </small>
      )}
      {!connections && offline && kind === 'image' && (
        <small className="agent-note">正在检测本机图片工具，完成后将更新服务列表。</small>
      )}
      {offline && kind === 'video' && (
        <small className="agent-note warn">仅制作动态分镜，人物为示意绘制。离线预演不会生成 AI 成片。</small>
      )}
      {i2v && (
        <label className="agent-note wan-mode">
          <span>默认采样模式</span>
          <select
            aria-label={premium ? '精品镜头采样模式' : '视频采样模式'}
            value={fast ? 'lightx2v' : 'standard'}
            onChange={(event) =>
              set({
                provider,
                model,
                resolution,
                lightx2v: event.target.value === 'lightx2v',
              })
            }
          >
            <option value="lightx2v">
              LightX2V 加速 · 4 步{!boosted?.ready && (connections ? ' · 待接入' : ' · 检测中')}
            </option>
            <option value="standard">标准 · 20 步</option>
          </select>
        </label>
      )}
      {localVideo && model === wanSoundModel.id && (
        <small className="agent-note">
          S2V 接收人声、参考图和骨骼。分镜详情可导入对白与姿态，或自动使用已有配音。仅 480p。
          {unavailable && ' 请运行 npm run comfy:s2v。'}
        </small>
      )}
      {h3 && (
        <small className="agent-note">
          {h3Inputs}
          {h3AudioStatus(selected?.status)}
          {connections?.media?.comfyui?.images?.['flux-2-klein-4b']?.ready
            ? '缺少首帧时由 FLUX.2 Klein 4B 合成。'
            : '请先在分镜中准备首帧。'}
        </small>
      )}
      {localVideo && !h3 && (i2v || !unavailable) && (
        <small className="agent-note">
          {i2v && 'A14B 仅支持图生视频，可在分镜详情为单个镜头单独设置采样模式。'}
          本机渲染，每个镜头 3 至 5 秒。建议先用 480p 试做一个镜头。
          {connections?.media?.comfyui?.images?.['flux-2-klein-4b']?.ready
            ? '没有指定首帧时，先由 FLUX.2 Klein 4B 合成。'
            : connections && !unavailable && 'FLUX.2 Klein 4B 未就绪，请补齐模型或手动指定首帧。'}
        </small>
      )}
      {localImage && !unavailable && !style && (
        <small className="agent-note">
          {model === 'flux-2-klein-4b'
            ? '本机生图，可使用一张风格图和一张同名角色参考图。'
            : '本机文生图，仅使用文字描述，不发送参考图。'}
        </small>
      )}
      {provider === 'codex' && !unavailable && (
        <small className="agent-note">生图仅使用 Codex CLI 的 ChatGPT 登录，不支持直接使用 API Key。</small>
      )}
      {split && provider === 'gemini' && (
        <small className="agent-note">本档使用 Gemini API，生成时会发送创作资料，可能产生费用。</small>
      )}
      {customImage && (
        <small className={'agent-note' + (unavailable ? ' warn' : '')}>
          {unavailable
            ? connections?.media?.customImage?.detail || '请先配置自定义图片 API。'
            : !style && connections?.media?.customImage?.references === true
              ? '将发送图片提示词和最多两张参考图（风格图、同名角色图）。'
              : '只发送图片提示词，不发送参考图。'}
          <button type="button" className="media-connect" onClick={() => configure('imageApi')}>
            配置图片 API
          </button>
        </small>
      )}
      {customVideo && (
        <small className={'agent-note' + (unavailable ? ' warn' : '')}>
          {unavailable || !settings ? (
            video?.detail || '请先配置自定义视频 API。'
          ) : (
            <>
              {settings.mode === 'image'
                ? '图生视频，使用已生成的分镜首帧或手动指定的首帧。首帧和提示词将发送到所选服务。'
                : '文生视频，仅发送提示词，不发送首帧。'}
              {settings.audio ? '请求生成声音。' : '不请求生成声音。'}云端生成可能收费。
            </>
          )}
          <button type="button" className="media-connect" onClick={() => configure('videoApi')}>
            配置视频 API
          </button>
        </small>
      )}
      {unavailable && !custom && (
        <small className="agent-note warn">
          {!connections ? (
            '正在检测服务…'
          ) : !service?.ready || missingLocal ? (
            <>
              {!service
                ? '未检测到已保存的服务，请刷新状态或重新选择。'
                : localImage
                  ? selected?.status?.detail || '请启动本机 ComfyUI 并检查图片模型，再刷新状态。'
                  : localVideo
                    ? !h3 && connections.media?.comfyui?.canStart
                      ? '请在「模型接入」启动本机 ComfyUI，再生成视频。'
                      : comfyVideoIssue(connections.media?.comfyui, model, fast)
                    : provider === 'gemini'
                      ? '请配置 Gemini API Key。Gemini CLI 登录仅用于文本。'
                      : '请确认本机 ' + providerName + ' CLI 已登录并支持' + title + '。'}
              <button type="button" className="media-connect" onClick={() => configure()}>
                检查接入
              </button>
            </>
          ) : (
            '此模型或分辨率当前不可用，请重新选择。'
          )}
        </small>
      )}
    </div>
  )
}

export function MediaAgents(props: Props) {
  const { value, change } = props
  const split = !!value.premiumVideo
  return (
    <div className="agent-table">
      <div className="agent-row agent-head" aria-hidden="true">
        <span>制作</span>
        <span>服务</span>
        <span>模型</span>
        <span>分辨率</span>
      </div>
      <MediaRow {...props} kind="image" />
      {!props.imageOnly && (
        <>
          <MediaRow {...props} kind="video" />
          <label className="tier-option">
            <input
              type="checkbox"
              checked={split}
              aria-label="单独设置精品镜头"
              onChange={(e) => {
                const { image, video } = value
                change(
                  e.target.checked
                    ? {
                        image,
                        video,
                        premiumVideo: video.provider === 'comfyui' ? { ...video } : defaultVideoAgent(),
                      }
                    : { image, video },
                )
              }}
            />
            <span>单独设置精品镜头</span>
            <small>
              导演在分镜时逐镜分级，可在分镜详情手动调整。
              {split
                ? '下方设置仅用于精品镜头。取消勾选后，所有镜头都使用常规设置。'
                : '当前两档共用上方的视频生成设置。'}
            </small>
          </label>
          {split && <MediaRow {...props} kind="video" premium />}
        </>
      )}
    </div>
  )
}
