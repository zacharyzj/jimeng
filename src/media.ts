import type { Connections } from './api.ts'
import type {
  ComfyImageModel,
  ComfyModelStatus,
  ComfyStatus,
  ComfyVideoModel,
  MediaAgent,
  MediaAgents,
  MediaKind,
  MediaProvider,
  Project,
  Shot,
  ShotTier,
} from './types.ts'

type MediaModel = { id: string; label: string; resolutions: string[]; status?: ComfyModelStatus }
type Choice = { provider: MediaProvider; label: string; ready: boolean; models: MediaModel[] }

const imageSizes = ['1K', '2K', '4K']
export const customImageLabel = '自定义图片 API'
export const customVideoLabel = '自定义视频 API'
export const comfyImageModels = [
  { id: 'z-image-turbo', label: 'Z-Image Turbo' },
  { id: 'flux-2-klein-4b', label: 'FLUX.2 Klein 4B' },
] satisfies { id: ComfyImageModel; label: string }[]
export const defaultComfyImage = comfyImageModels[0].id
type VideoModel = MediaModel & { id: ComfyVideoModel }
export const wanModel = {
  id: 'wan2.2-ti2v-5b',
  label: 'Wan 2.2 TI2V 5B',
  resolutions: ['480p', '720p'],
} satisfies VideoModel
export const wan14Model = {
  id: 'wan2.2-i2v-a14b-q4-k-m',
  label: 'Wan 2.2 I2V A14B Q4_K_M',
  resolutions: ['480p', '720p'],
} satisfies VideoModel
export const wanSoundModel = {
  id: 'wan2.2-s2v-14b-fp8',
  label: 'Wan 2.2 S2V 14B · 音频与骨骼',
  resolutions: ['480p'],
} satisfies VideoModel
export const h3Model = {
  id: 'minimax-h3-i2v-int8',
  label: 'MiniMax H3 INT8 Turbo',
  resolutions: ['480p', '576p', '720p'],
} satisfies VideoModel
export const h3Inputs =
  '本机图生视频 · 8 步 · 24 fps。480p 适合试镜，常规镜头建议 576p，精品镜头可试 720p。分辨率越高，耗时通常越长。H3 使用首帧和文字提示，可选画内配音引导。输出视频不嵌入声音，不传骨骼和尾帧。'
export function h3AudioStatus(status?: ComfyModelStatus) {
  if (!status?.ready) return '启动 H3 后检测配音引导。'
  return status.h3Audio
    ? '配音引导已就绪，可在确认生成视频时切换。'
    : '当前服务未检测到 H3 配音引导，仍可使用首帧和文字生成。'
}
export const comfyVideoModels = [wanModel, wan14Model, wanSoundModel, h3Model]

export function wanLabel(id?: string) {
  if (!id) return wanModel.label
  return comfyVideoModels.find((m) => m.id === id)?.label ?? id
}

// Older services expose the 5B status at the top level. It says nothing about A14B.
export function comfyVideoStatus(comfy?: ComfyStatus, id?: string): ComfyModelStatus | undefined {
  const model = comfyVideoModels.find((m) => m.id === (id || wanModel.id))
  if (!model) return
  return comfy?.videos?.[model.id] ?? (model.id === wanModel.id ? comfy : undefined)
}

export function comfyVideoIssue(comfy?: ComfyStatus, id?: string, lightx2v = false) {
  const status = comfyVideoStatus(comfy, id)
  if (status?.ready && id === wan14Model.id && lightx2v && !comfy?.lightx2v?.ready)
    return comfy?.lightx2v?.detail || '当前服务未检测到 LightX2V，请刷新状态或选择标准模式。'
  if (status?.ready) return '此分辨率当前不可用，请重新选择。'
  if (id === wan14Model.id && comfy?.canStart14)
    return '已安装 A14B，当前服务还未加载。可单独启动 14B 服务，原有服务会继续运行。'
  if (id === h3Model.id && comfy?.canStartH3) return '已安装 MiniMax H3，请启动本机 H3 服务。'
  return status?.detail || wanLabel(id) + ' 未就绪，请检查本机服务和模型文件，再刷新状态。'
}

export function supportsLightX2V(agent: MediaAgent) {
  return agent.provider === 'comfyui' && agent.model === wan14Model.id
}

// Undefined means inherit, including for pre-0.5.14 projects. Explicit
// false is the standard model and must survive saves and resolution changes.
export function wanAcceleration(agent: MediaAgent, kind: MediaKind, shot?: Pick<Shot, 'lightx2v'>) {
  if (kind !== 'video' || !supportsLightX2V(agent)) return {}
  return { lightx2v: typeof shot?.lightx2v === 'boolean' ? shot.lightx2v : agent.lightx2v !== false }
}

export function samplingLabel(fast: boolean) {
  return fast ? 'LightX2V 加速 · 4 步' : '标准 · 20 步'
}

export function defaultVideoAgent(): MediaAgent {
  return { provider: 'comfyui', model: wanModel.id, resolution: '480p' }
}

// Only persisted projects need migration. Keep the legacy shared Gemini setting and
// do not change images or override an explicit preview selection from the new UI.
export function restoredMediaAgents(
  p: Pick<Project, 'media' | 'mediaAgents'>,
  version?: number,
): MediaAgents {
  const premium = p.mediaAgents?.premiumVideo
  const restored = restoreBaseAgents(p, version)
  return premium ? { ...restored, premiumVideo: cleanMediaAgent(premium, 'video') } : restored
}

function restoreBaseAgents(p: Pick<Project, 'media' | 'mediaAgents'>, version?: number): MediaAgents {
  const savedImage = p.mediaAgents?.image
  const image =
    savedImage?.provider === 'customVideo'
      ? { provider: 'demo' as const }
      : savedImage && savedImage.provider !== 'custom'
        ? savedImage
        : mediaAgent(p, 'image')
  const video = p.mediaAgents?.video ?? (p.media === 'gemini' ? { provider: 'gemini' } : undefined)
  if (video?.provider === 'customVideo') return { image, video: { provider: 'customVideo' } }
  if (video && (supportsLightX2V(video) || (video.provider === 'comfyui' && video.model === h3Model.id)))
    return { image, video: mediaAgent(p, 'video') }
  if (
    video?.provider === 'gemini' ||
    video?.provider === 'comfyui' ||
    (video?.provider === 'demo' && (version ?? 1) >= 2)
  )
    return { image, video }
  return { image, video: defaultVideoAgent() }
}

export const geminiMediaModels: Record<MediaKind, MediaModel[]> = {
  image: [
    { id: 'gemini-nano-banana-3', label: 'Nano Banana 3', resolutions: [...imageSizes, '8K'] },
    { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', resolutions: imageSizes },
    { id: 'gemini-3.1-flash-image', label: 'Nano Banana 2', resolutions: imageSizes },
    { id: 'gemini-3-pro-image', label: 'Nano Banana Pro', resolutions: imageSizes },
  ],
  video: [
    {
      id: 'gemini-omni-1.2-flash',
      label: 'Gemini Omni 1.2 Flash',
      resolutions: ['360p', '720p', '1080p', '4k'],
    },
  ],
}

export function acceptsMediaModel(kind: MediaKind, id: string) {
  if (!/^[a-zA-Z0-9][\w.:-]{0,127}$/.test(id)) return false
  const other = kind === 'image' ? 'video' : 'image'
  return !geminiMediaModels[other].some((m) => m.id === id)
}

export function mediaAgent(p: Pick<Project, 'media' | 'mediaAgents'>, kind: MediaKind): MediaAgent {
  const agent = p.mediaAgents?.[kind]
  if (!agent) {
    if (p.media === 'gemini') return { provider: 'gemini' }
    return kind === 'video' ? defaultVideoAgent() : { provider: 'demo' }
  }
  return cleanMediaAgent(agent, kind)
}

export function shotTier(shot: Pick<Shot, 'directorTier' | 'tierOverride'>): ShotTier {
  return (shot.tierOverride ?? shot.directorTier) === 'premium' ? 'premium' : 'standard'
}

type VideoProject = Pick<Project, 'media' | 'mediaAgents'>
export function shotVideoAgent(p: VideoProject, shot?: Shot): MediaAgent {
  if (!shot) return mediaAgent(p, 'video')
  const premium = p.mediaAgents?.premiumVideo
  const base =
    premium && shotTier(shot) === 'premium' ? cleanMediaAgent(premium, 'video') : mediaAgent(p, 'video')
  return { ...base, ...wanAcceleration(base, 'video', shot) }
}
export function usesLocalVideo(p: VideoProject) {
  return mediaAgent(p, 'video').provider === 'comfyui' || p.mediaAgents?.premiumVideo?.provider === 'comfyui'
}

function cleanMediaAgent(agent: MediaAgent, kind: MediaKind): MediaAgent {
  // Only forward the settings for the requested task, even for imported projects.
  const { provider, model, resolution } = agent
  // Custom endpoint, credentials, reference policy and model belong to the service.
  if (provider === 'custom' || provider === 'customVideo') return { provider }
  if (provider === 'comfyui' && kind === 'image')
    return { provider, model: model || defaultComfyImage, resolution }
  return { provider, model, resolution, ...wanAcceleration(agent, kind) }
}

export function mediaChoices(kind: MediaKind, connections?: Connections): Choice[] {
  const builtins = geminiMediaModels[kind]
  const custom = connections?.models?.[kind === 'image' ? 'imageModel' : 'videoModel']
  const models =
    custom && !builtins.some((m) => m.id === custom) && acceptsMediaModel(kind, custom)
      ? [...builtins, { id: custom, label: custom + ' · 自定义', resolutions: [] }]
      : builtins
  const choices: Choice[] = [{ provider: 'demo', label: '离线预演', ready: true, models: [] }]
  if (kind === 'image' && connections?.media?.codexImage) {
    choices.push({
      provider: 'codex',
      label: 'Codex CLI（试用）',
      ready: !!connections.providers.codex.ready,
      models: [],
    })
  }
  const comfy = connections?.media?.comfyui
  if (kind === 'image') {
    const images = comfyImageModels.map((m) => ({ ...m, resolutions: [], status: comfy?.images?.[m.id] }))
    choices.push({
      provider: 'comfyui',
      label: 'ComfyUI 本机',
      ready: images.some((m) => m.status?.ready),
      models: images,
    })
  } else {
    const videos = comfyVideoModels.map((m) => ({ ...m, status: comfyVideoStatus(comfy, m.id) }))
    choices.push({
      provider: 'comfyui',
      label: 'ComfyUI 本机',
      ready: videos.some((m) => m.status?.ready),
      models: videos,
    })
  }
  if (kind === 'image' && connections?.media?.antigravityImage) {
    choices.push({
      provider: 'antigravity',
      label: 'Antigravity CLI（试用）',
      ready: !!connections.providers.antigravity?.ready,
      models: [],
    })
  }
  choices.push({
    provider: 'gemini',
    label: 'Gemini API',
    ready: !!connections?.providers.gemini?.api,
    models,
  })
  if (kind === 'image') {
    const service = connections?.media?.customImage
    const model = service?.model
    choices.push({
      provider: 'custom',
      label: customImageLabel,
      ready: service?.ready === true,
      models: model ? [{ id: model, label: model, resolutions: [] }] : [],
    })
  } else {
    const service = connections?.media?.customVideo
    const model = service?.model || service?.settings?.model
    const size = service?.settings?.resolution
    choices.push({
      provider: 'customVideo',
      label: customVideoLabel,
      ready: service?.ready === true,
      models: model ? [{ id: model, label: model, resolutions: size ? [size] : [] }] : [],
    })
  }
  return choices
}

export function mediaReady(agent: MediaAgent, kind: MediaKind, connections?: Connections) {
  const choice = mediaChoices(kind, connections).find((c) => c.provider === agent.provider)
  if (!choice?.ready) return false
  if (agent.provider === 'custom') return kind === 'image'
  if (agent.provider === 'customVideo') return kind === 'video'
  if (agent.provider === 'comfyui' && kind === 'image') {
    const id = agent.model || defaultComfyImage
    return !agent.resolution && !!choice.models.find((m) => m.id === id)?.status?.ready
  }
  if (agent.provider === 'comfyui') {
    const model = choice.models.find((m) => m.id === (agent.model || wanModel.id))
    if (wanAcceleration(agent, kind).lightx2v && !connections?.media?.comfyui?.lightx2v?.ready) return false
    return !!model?.status?.ready && (!agent.resolution || model.resolutions.includes(agent.resolution))
  }
  if (agent.provider !== 'gemini') return !agent.model && !agent.resolution
  if (agent.model && !acceptsMediaModel(kind, agent.model)) return false
  const model = choice.models.find((m) => m.id === agent.model)
  return !agent.resolution || !!model?.resolutions.includes(agent.resolution)
}

export function mediaSummary(agent: MediaAgent, kind: MediaKind, connections?: Connections) {
  const option = mediaChoices(kind, connections).find((c) => c.provider === agent.provider)
  if (!option) return '已保存的媒体服务不可用'
  if (agent.provider === 'custom') return [option.label, option.models[0]?.label].filter(Boolean).join(' · ')
  if (agent.provider === 'customVideo') {
    const settings = connections?.media?.customVideo?.settings
    return [
      option.label,
      option.models[0]?.label,
      settings?.resolution,
      settings && (settings.mode === 'image' ? '图生视频' : '文生视频'),
      settings && (settings.audio ? '有声' : '无声'),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  if (agent.provider === 'comfyui' && kind === 'video')
    return [
      option.label,
      wanLabel(agent.model),
      agent.resolution || '480p',
      agent.model === h3Model.id ? '8 步 · 24 fps' : '',
      supportsLightX2V(agent) ? samplingLabel(agent.lightx2v !== false) : '',
    ]
      .filter(Boolean)
      .join(' · ')
  if (agent.provider !== 'gemini' && agent.provider !== 'comfyui') return option.label
  const id =
    agent.model ||
    (agent.provider === 'comfyui'
      ? defaultComfyImage
      : connections?.models?.[kind === 'image' ? 'imageModel' : 'videoModel'])
  const label = id ? option.models.find((m) => m.id === id)?.label || id : '跟随服务默认'
  return [option.label, label, agent.resolution].filter(Boolean).join(' · ')
}
