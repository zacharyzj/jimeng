import { Film, Image } from 'lucide-react'
import type { Connections } from './api.ts'
import { defaultComfyImage, mediaChoices, mediaReady } from './media.ts'
import { labels } from './project.ts'
import type { MediaAgent, MediaAgents as Settings, MediaKind, MediaProvider } from './types.ts'

type Props = {
  value: Settings
  change: (value: Settings) => void
  connections?: Connections
  configure: () => void
  imageOnly?: boolean
}

const names = { image: '图片生成', video: '视频生成' }

function MediaRow({ kind, value, change, connections, configure }: Props & { kind: MediaKind }) {
  const title = names[kind]
  const Icon = kind === 'image' ? Image : Film
  const agent = value[kind]
  const { provider, resolution = '' } = agent
  const localImage = provider === 'comfyui' && kind === 'image'
  const localVideo = provider === 'comfyui' && kind === 'video'
  const model = agent.model || (localImage ? defaultComfyImage : '')
  const choices = mediaChoices(kind, connections)
  const service = choices.find((option) => option.provider === provider)
  const models = service?.models ?? []
  const selected = models.find((option) => option.id === model)
  const sizes = selected?.resolutions ?? []
  const offline = provider === 'demo'
  const providerName = provider === 'comfyui' ? 'ComfyUI' : labels[provider]
  const fallbackLabel = offline
    ? kind === 'image'
      ? '示意图'
      : '动态分镜'
    : provider === 'gemini' || localVideo
      ? '跟随服务默认'
      : 'CLI 内置模型'
  const missingModel = !!model && !selected
  const missingSize = !!resolution && !sizes.includes(resolution)
  const unavailable = !offline && !mediaReady(agent, kind, connections)
  const missingImage = localImage && selected && !selected.status?.ready
  function set(next: MediaAgent) {
    change({ ...value, [kind]: next })
  }
  return (
    <div className="agent-row">
      <strong className="row">
        <Icon size={16} />
        {title}
      </strong>
      <select
        aria-label={title}
        value={provider}
        onChange={(e) => {
          const next = e.target.value as MediaProvider
          if (next === 'comfyui') {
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
        {choices.map((choice) => (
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
          disabled={offline || (!model && !models.length)}
          onChange={(e) => {
            const id = e.target.value
            const next = models.find((m) => m.id === id)
            set({
              provider,
              model: id || undefined,
              resolution: next?.resolutions.includes(resolution) ? resolution : undefined,
            })
          }}
        >
          {!localImage && <option value="">{fallbackLabel}</option>}
          {missingModel && (
            <option value={model} disabled>
              {model} · 已保存
            </option>
          )}
          {models.map((m) => (
            <option key={m.id} value={m.id} title={m.id || undefined}>
              {m.label}
              {localImage && !m.status?.ready && (connections ? ' · 待接入' : ' · 检测中')}
            </option>
          ))}
        </select>
      </label>
      <label>
        <small>分辨率</small>
        <select
          aria-label={title + '分辨率'}
          value={resolution}
          disabled={!resolution && !sizes.length}
          onChange={(e) =>
            set({ provider, model: model || undefined, resolution: e.target.value || undefined })
          }
        >
          <option value="">
            {localImage
              ? '按画幅'
              : offline
                ? '离线预设'
                : localVideo && !model
                  ? '默认 480p'
                  : !model && !sizes.length && models.some((m) => m.resolutions.length)
                    ? '先选模型'
                    : '默认'}
          </option>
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
      {!connections && offline && kind === 'image' && (
        <small className="agent-note">正在检测本机图片工具，完成后将更新服务列表。</small>
      )}
      {localVideo && !unavailable && (
        <small className="agent-note">本机渲染，每个镜头最长 5 秒。建议先用 480p 试做一个镜头。</small>
      )}
      {localImage && !unavailable && (
        <small className="agent-note">
          {model === 'flux-2-klein-4b'
            ? '本机生图，可使用一张风格图和一张同名角色参考图。'
            : '本机文生图，仅使用文字描述，不发送参考图。'}
        </small>
      )}
      {provider === 'codex' && !unavailable && (
        <small className="agent-note">生图仅使用 Codex CLI 的 ChatGPT 登录，不支持直接使用 API Key。</small>
      )}
      {unavailable && (
        <small className="agent-note warn">
          {!connections ? (
            '正在检测服务…'
          ) : !service?.ready || missingImage ? (
            <>
              {!service
                ? '未检测到已保存的服务，请刷新状态或重新选择。'
                : localImage
                  ? selected?.status?.detail || '请启动本机 ComfyUI 并检查图片模型，再刷新状态。'
                  : localVideo
                    ? connections.media?.comfyui?.detail || '请先启动本机 ComfyUI，再刷新状态。'
                    : provider === 'gemini'
                      ? '请配置 Gemini API Key。Gemini CLI 登录仅用于文本。'
                      : '请确认本机 ' + providerName + ' CLI 已登录并支持' + title + '。'}
              <button type="button" className="media-connect" onClick={configure}>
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
  return (
    <div className="agent-table">
      <div className="agent-row agent-head" aria-hidden="true">
        <span>制作</span>
        <span>服务</span>
        <span>模型</span>
        <span>分辨率</span>
      </div>
      <MediaRow {...props} kind="image" />
      {!props.imageOnly && <MediaRow {...props} kind="video" />}
    </div>
  )
}
