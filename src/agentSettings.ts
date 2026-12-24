import type { Connections } from './api.ts'
import { fallbackCatalog } from './modelCatalog.ts'
import { defaultVideoAgent, wanAcceleration } from './media.ts'
import { imageSettings, type CustomImageSettings } from './customImage.ts'
import { videoSettings, type CustomVideoSettings } from './customVideo.ts'
import { roles } from './project.ts'
import { defaultTextTimeout, textTimeoutChoices } from './timeouts.ts'
import {
  providerIds,
  type AgentOptions,
  type MediaAgent,
  type MediaAgents,
  type MediaKind,
  type ModelOption,
  type Project,
  type Provider,
  type Role,
} from './types.ts'

export type AgentSettings = Pick<Project, 'agents' | 'agentOptions' | 'simpleScenes'> & {
  mediaAgents: MediaAgents
}
export const roleIds = Object.keys(roles) as Role[]
const defaultKey = 'muxu.agent-defaults.v2'
const modelKey = 'muxu.service-models.v2'
const customId = /^[a-zA-Z0-9][\w.:-]{0,127}$/
const effortLabels = new Map(
  Object.entries({
    none: '不思考',
    off: '关闭',
    enabled: '开启',
    minimal: '极低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '极高',
    max: '最高',
    ultra: '超强',
    persistent: '持续推理',
  }),
)
export function effortLabel(effort: string) {
  return effortLabels.get(effort) || effort
}

// Remember explicit choices even if an account or CLI is temporarily unavailable.
// Invalid entries use only local defaults. Preview video is opt-in from v2 onwards.
function readMediaAgent(kind: MediaKind, agent?: MediaAgent, legacy = false): MediaAgent {
  const fallback = kind === 'video' ? defaultVideoAgent() : ({ provider: 'demo' } as const)
  if (kind === 'video' && agent?.provider === 'demo' && !legacy) return { provider: 'demo' }
  if (kind === 'image' && agent?.provider === 'custom') return { provider: 'custom' }
  if (kind === 'video' && agent?.provider === 'customVideo') return { provider: 'customVideo' }
  const services = kind === 'video' ? ['gemini', 'comfyui'] : ['gemini', 'antigravity', 'codex', 'comfyui']
  if (!agent || !services.includes(agent.provider)) return fallback
  const { provider, model, resolution } = agent
  if (model !== undefined && (typeof model !== 'string' || !customId.test(model))) return fallback
  if (resolution !== undefined && (typeof resolution !== 'string' || !/^[\w.-]{1,20}$/.test(resolution)))
    return fallback
  return { provider, model, resolution, ...wanAcceleration(agent, kind) }
}

// Read only role settings. Ignore unrelated data and never copy connection secrets into a project.
export function loadAgentDefaults(): AgentSettings {
  const agents: Project['agents'] = { writer: 'demo', analyst: 'demo', director: 'demo' }
  const agentOptions: NonNullable<Project['agentOptions']> = {}
  const mediaAgents: MediaAgents = { image: { provider: 'demo' }, video: defaultVideoAgent() }
  let simpleScenes = false
  try {
    const current = localStorage.getItem(defaultKey)
    const stored = JSON.parse(current ?? localStorage.getItem('muxu.agent-defaults.v1') ?? 'null')
    simpleScenes = stored?.simpleScenes === true
    mediaAgents.image = readMediaAgent('image', stored?.mediaAgents?.image)
    mediaAgents.video = readMediaAgent('video', stored?.mediaAgents?.video, !current)
    if (current && stored?.mediaAgents?.premiumVideo)
      mediaAgents.premiumVideo = readMediaAgent('video', stored.mediaAgents.premiumVideo)
    for (const role of roleIds) {
      const provider = stored?.agents?.[role]
      if (!providerIds.includes(provider)) continue
      agents[role] = provider
      const model = stored?.agentOptions?.[role]?.model
      const effort = stored?.agentOptions?.[role]?.effort
      if (typeof model !== 'string' || !model || model.length > 256) continue
      agentOptions[role] = { model }
      if (typeof effort === 'string' && effort && effort.length <= 32) agentOptions[role].effort = effort
    }
  } catch {
    // Damaged or unavailable preferences leave all defaults local.
  }
  return { agents, agentOptions, mediaAgents, simpleScenes }
}

export function saveAgentDefaults({ agents, agentOptions, mediaAgents, simpleScenes }: AgentSettings) {
  localStorage.setItem(
    defaultKey,
    JSON.stringify({
      agents,
      agentOptions,
      mediaAgents: {
        image: readMediaAgent('image', mediaAgents.image),
        video: readMediaAgent('video', mediaAgents.video),
        ...(mediaAgents.premiumVideo
          ? { premiumVideo: readMediaAgent('video', mediaAgents.premiumVideo) }
          : {}),
      },
      simpleScenes: simpleScenes === true,
    }),
  )
}

// Translate the v0.5.11 storage format once on read. New configurations never
// infer request parameters from the model name.
function savedImageSettings(value: unknown) {
  const old = value as Record<string, unknown>
  if (old.protocol !== 'oneagent') return imageSettings(value)
  const { model, url, size, references, noKey } = old
  const base = { protocol: 'gateway', model, url, size, references, noKey }
  const id = typeof model === 'string' ? model.trim().toLowerCase().split('/').at(-1)! : ''
  if (id.startsWith('doubao-seedream')) {
    return imageSettings({
      ...base,
      size: 'auto',
      resolutionField: 'size',
      resolution: '2K',
      referenceField: 'image',
      omitCount: true,
      disableWatermark: true,
    })
  }
  if (size === 'ratio' && (id.startsWith('gpt-image-') || id.startsWith('gemini-'))) {
    const usesQuality = id.startsWith('gemini-')
    return imageSettings({
      ...base,
      resolutionField: usesQuality ? 'quality' : 'resolution',
      resolution: usesQuality && /-lite(?:-|$)/.test(id) ? '1K' : (old.resolution ?? '1K'),
    })
  }
  return imageSettings(base)
}

// Whitelist the non-secret fields in both directions. Never persist API keys
// or allow arbitrary local storage entries to be replayed to the service.
function publicDefaults(data: Record<string, unknown>) {
  const result: Record<string, string | boolean | number | CustomImageSettings | CustomVideoSettings> = {}
  if (data.customImage) {
    try {
      result.customImage = savedImageSettings(data.customImage)
    } catch {
      // Ignore a damaged custom URL without discarding unrelated service choices.
    }
  }
  if (data.customVideo) {
    try {
      result.customVideo = videoSettings(data.customVideo)
    } catch {
      // A bad video configuration must not discard image or text settings.
    }
  }
  if (typeof data.preferGeminiCli === 'boolean') result.preferGeminiCli = data.preferGeminiCli
  const minutes = data.textTimeoutMinutes
  if (typeof minutes === 'number' && minutes !== defaultTextTimeout && textTimeoutChoices.includes(minutes))
    result.textTimeoutMinutes = minutes
  for (const field of ['codexModel', 'geminiModel', 'deepseekModel', 'imageModel', 'videoModel']) {
    const value = data[field]
    if (typeof value === 'string' && customId.test(value)) result[field] = value
  }
  return result
}

export function saveModelDefaults({ models, preferGeminiCli, textTimeoutMinutes, media }: Connections) {
  const defaults = publicDefaults({
    ...models,
    preferGeminiCli,
    textTimeoutMinutes,
    customImage: media?.customImage?.settings,
    customVideo: media?.customVideo?.settings,
  })
  localStorage.setItem(modelKey, JSON.stringify(defaults))
}

export function loadModelDefaults() {
  try {
    const current = localStorage.getItem(modelKey)
    if (current) return publicDefaults(JSON.parse(current))
    // On upgrade, keep model IDs and CLI preferences but start with the new
    // 60-minute budget. Subsequent changes use the current settings key.
    const previous = publicDefaults(JSON.parse(localStorage.getItem('muxu.service-models.v1') || '{}'))
    delete previous.textTimeoutMinutes
    return previous
  } catch {
    return {}
  }
}

export function modelsFor(provider: Provider, connections?: Connections): ModelOption[] {
  if (provider === 'demo') return []
  const choices = connections?.catalog?.[provider] ?? fallbackCatalog[provider]
  const custom =
    provider === 'codex' || provider === 'gemini' || provider === 'deepseek'
      ? connections?.models?.[`${provider}Model`]
      : undefined
  return custom && customId.test(custom) && !choices.some((m) => m.id === custom)
    ? [...choices, { id: custom, label: custom + ' · 自定义', efforts: [] }]
    : choices
}

export function optionSummary(provider: Provider, options?: AgentOptions, connections?: Connections) {
  if (provider === 'demo' || !options?.model) return ''
  const model = modelsFor(provider, connections).find((m) => m.id === options.model)
  return [model?.label || options.model, options.effort && '思考强度 ' + effortLabel(options.effort)]
    .filter(Boolean)
    .join(' · ')
}

// Catalogs may change between launches. Do not downgrade an explicit choice without notice.
export function invalidOptions(provider: Provider, options?: AgentOptions, connections?: Connections) {
  if (provider === 'demo' || !options?.model) return false
  const model = modelsFor(provider, connections).find((m) => m.id === options.model)
  if (!model && (provider === 'harness' || !customId.test(options.model))) return true
  return !!options.effort && !model?.efforts.includes(options.effort)
}
