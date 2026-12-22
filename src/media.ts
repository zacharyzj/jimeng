import type { Connections } from './api.ts'
import type {
  ComfyImageModel,
  ComfyModelStatus,
  MediaAgent,
  MediaKind,
  MediaProvider,
  Project,
} from './types.ts'

type MediaModel = { id: string; label: string; resolutions: string[]; status?: ComfyModelStatus }
type Choice = { provider: MediaProvider; label: string; ready: boolean; models: MediaModel[] }

const imageSizes = ['1K', '2K', '4K']
export const comfyImageModels = [
  { id: 'z-image-turbo', label: 'Z-Image Turbo' },
  { id: 'flux-2-klein-4b', label: 'FLUX.2 Klein 4B' },
] satisfies { id: ComfyImageModel; label: string }[]
export const defaultComfyImage = comfyImageModels[0].id
export const wanModel = { id: 'wan2.2-ti2v-5b', label: 'Wan 2.2 TI2V 5B', resolutions: ['480p', '720p'] }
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
  if (!agent) return { provider: p.media === 'gemini' ? 'gemini' : 'demo' }
  // Only forward the settings for the requested task, even for imported projects.
  const { provider, model, resolution } = agent
  if (provider === 'comfyui' && kind === 'image')
    return { provider, model: model || defaultComfyImage, resolution }
  return { provider, model, resolution }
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
    choices.push({
      provider: 'comfyui',
      label: 'ComfyUI 本机',
      ready: !!comfy?.ready,
      models: [wanModel],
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
  return choices
}

export function mediaReady(agent: MediaAgent, kind: MediaKind, connections?: Connections) {
  const choice = mediaChoices(kind, connections).find((c) => c.provider === agent.provider)
  if (!choice?.ready) return false
  if (agent.provider === 'comfyui' && kind === 'image') {
    const id = agent.model || defaultComfyImage
    return !agent.resolution && !!choice.models.find((m) => m.id === id)?.status?.ready
  }
  if (agent.provider === 'comfyui')
    return (
      (!agent.model || agent.model === wanModel.id) &&
      (!agent.resolution || wanModel.resolutions.includes(agent.resolution))
    )
  if (agent.provider !== 'gemini') return !agent.model && !agent.resolution
  if (agent.model && !acceptsMediaModel(kind, agent.model)) return false
  const model = choice.models.find((m) => m.id === agent.model)
  return !agent.resolution || !!model?.resolutions.includes(agent.resolution)
}

export function mediaSummary(agent: MediaAgent, kind: MediaKind, connections?: Connections) {
  const option = mediaChoices(kind, connections).find((c) => c.provider === agent.provider)
  if (!option) return '已保存的媒体服务不可用'
  if (agent.provider === 'comfyui' && kind === 'video')
    return [option.label, wanModel.label, agent.resolution || '480p'].join(' · ')
  if (agent.provider !== 'gemini' && agent.provider !== 'comfyui') return option.label
  const id =
    agent.model ||
    (agent.provider === 'comfyui'
      ? defaultComfyImage
      : connections?.models?.[kind === 'image' ? 'imageModel' : 'videoModel'])
  const label = id ? option.models.find((m) => m.id === id)?.label || id : '跟随服务默认'
  return [option.label, label, agent.resolution].filter(Boolean).join(' · ')
}
