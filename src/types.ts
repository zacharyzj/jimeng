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
  imageOutdated?: boolean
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
  videoPrompt?: string
  videoOutdated?: boolean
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
export type ScriptField = 'title' | 'outline' | 'body'
// Chat and model-facing episode numbers start at 1. Media is always addressed by stable local id.
export type WriterTarget = { kind: 'script'; scope: 'all' | number; focus: number; outline: boolean }
export type ProductionTarget =
  { kind: 'assets'; asset?: string } | { kind: 'shots' | 'video'; episode: number; shot?: string }
export type ChatTarget = WriterTarget | ProductionTarget
type Change = {
  label: string
  original: string
  value: string
  decision?: 'applied' | 'discarded'
}
export type WriterChange = Change & { kind: 'script'; episode: number; field: ScriptField }
export type ProductionChange = Change &
  (
    | { kind: 'assets'; id: string; field: 'description' }
    | {
        kind: 'shots'
        episode: number
        id: string
        field: 'camera' | 'description' | 'scene' | 'dialogue' | 'seconds' | 'characters'
        originalVideoPrompt?: string
      }
    | { kind: 'video'; episode: number; id: string; field: 'videoPrompt' }
  )
export type ChatChange = WriterChange | ProductionChange
// Messages are append-only. All episode replies in a review reference the same user message.
export type ReviewQueue = {
  questionIndex: number
  start: number
  end: number
  next: number
  outline: boolean
}
export type AgentReply = {
  provider: Provider
  target: ChatTarget
  label: string
  changes: ChatChange[]
  review?: { questionIndex: number; summary: string }
}
export type ProjectMessage = { role: 'user' | 'assistant'; text: string; chat?: AgentReply; thread?: string }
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
  messages: ProjectMessage[]
  scriptReview?: ReviewQueue
}
export type Task = 'outline' | 'body' | 'analyze' | 'shots'
