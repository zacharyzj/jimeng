export const providerIds = ['codex', 'antigravity', 'harness', 'gemini', 'deepseek'] as const
export type Provider = (typeof providerIds)[number] | 'demo'
export type TextCLI = 'antigravity' | 'harness'
export function isTextCLI(provider: Provider): provider is TextCLI {
  return provider === 'antigravity' || provider === 'harness'
}
export type Role = 'writer' | 'analyst' | 'director'
export type AgentOptions = { model?: string; effort?: string }
export type ModelOption = { id: string; label: string; efforts: string[] }
export type ModelCatalog = Record<Exclude<Provider, 'demo'>, ModelOption[]>
export type MediaKind = 'image' | 'video'
export type MediaProvider = 'demo' | 'gemini' | 'antigravity' | 'codex' | 'comfyui'
export type ComfyImageModel = 'z-image-turbo' | 'flux-2-klein-4b'
export type ComfyModelStatus = { ready: boolean; detail: string; port?: number }
export type ComfyStatus = {
  ready: boolean
  detail: string
  port?: number
  model?: string
  canStart?: boolean
  images?: Partial<Record<ComfyImageModel, ComfyModelStatus>>
}
export type MediaAgent = { provider: MediaProvider; model?: string; resolution?: string }
export type MediaAgents = Record<MediaKind, MediaAgent>
export type Reference = { name: string; type: 'text' | 'image' | 'video'; data: string }
export type Style = { name: string; prompt: string; image: string }
export type Asset = {
  id: string
  kind: 'character' | 'scene' | 'prop'
  name: string
  variant: string
  description: string
  episodes: number[] // 1-based
  image?: string
}
export type Shot = {
  id: string
  scene: string
  characters: string[]
  camera: string
  description: string
  dialogue: string
  seconds: number
  video?: Blob
  firstFrame?: string
  dubbing?: import('./sound.ts').Dubbing
  synced?: Blob
}
export type Episode = {
  title: string
  outline: string
  body: string
  shots: Shot[]
  shotSource?: string
  music?: import('./sound.ts').Soundtrack
}
export type Script = { title: string; episodes: Episode[] }
export type Version = Script & { time: number; label: string }
export type Project = Script & {
  id: string
  updated: number
  prompt: string
  audience: string
  style: Style
  ratio: string
  references: Reference[]
  agents: Record<Role, Provider>
  agentOptions?: Partial<Record<Role, AgentOptions>>
  memory: string
  memoryEnabled: boolean
  versions: Version[]
  assets: Asset[]
  stale?: boolean
  mediaAgents?: MediaAgents
  // Projects saved before separate image and video services used one setting.
  media?: 'demo' | 'gemini'
  portrait: string
  shotLength: number
  messages: { role: 'user' | 'assistant'; text: string }[]
}
export type Task = 'outline' | 'body' | 'analyze' | 'shots'
