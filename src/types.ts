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
export type MediaProvider = 'demo' | 'gemini' | 'antigravity' | 'codex' | 'comfyui' | 'custom' | 'customVideo'
export type ComfyImageModel = 'z-image-turbo' | 'flux-2-klein-4b'
export type ComfyVideoModel = 'wan2.2-ti2v-5b' | 'wan2.2-i2v-a14b-q4-k-m'
export type ComfyModelStatus = { ready: boolean; detail: string; port?: number }
export type ComfyStatus = {
  ready: boolean
  detail: string
  port?: number
  model?: string
  canStart?: boolean
  canStart14?: boolean
  lightx2v?: ComfyModelStatus
  images?: Partial<Record<ComfyImageModel, ComfyModelStatus>>
  videos?: Partial<Record<ComfyVideoModel, ComfyModelStatus>>
}
export type MediaAgent = { provider: MediaProvider; model?: string; resolution?: string; lightx2v?: boolean }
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
  videoSource?: 'demo' | 'comfyui' | 'gemini' | 'customVideo'
  // A14B only. Absence follows the project. The rendered clip may still use
  // a different mode until the next successful retake.
  lightx2v?: boolean
  videoLightx2v?: boolean
  videoReceipt?: string
  videoPrompt?: string
  direction?: import('./videoDirector.ts').VideoDirection
  draftDirection?: import('./videoDirector.ts').VideoDirection
  quality?: import('./videoReview.ts').VideoQuality
  audit?: import('./directorReview.ts').Audit
  videoOutdated?: boolean
  firstFrame?: string
  keyFrame?: string
  storyFirst?: boolean
  framesOutdated?: boolean
  autoFrameKey?: string
  dubbing?: import('./sound.ts').Dubbing
  ambience?: import('./shotAmbience.ts').AmbienceTrack
  mouth?: import('./sound.ts').Mouth
  synced?: Blob
  lipSync?: {
    model: 'latentsync' | 'musetalk'
    start?: number
    end?: number
    offsetMs?: number
    afterPost?: boolean
    segments?: import('./sound.ts').LipSegment[]
    casting?: {
      provider: Provider
      skipped: string[]
      decisions: import('./faceMatch.ts').FaceMatchResult['matches']
    }
    audit?: import('./directorReview.ts').Audit
  }
  processed?: import('./sound.ts').ProcessedShot
}
export type Episode = {
  title: string
  outline: string
  body: string
  shots: Shot[]
  shotSource?: string
  music?: import('./sound.ts').Soundtrack
  subtitles?: import('./sound.ts').Subtitles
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
  characterVoices?: Record<string, import('./characterVoice.ts').CharacterVoice>
  stale?: boolean
  mediaAgents?: MediaAgents
  simpleScenes?: boolean
  storyFrames?: boolean
  // Projects saved before separate image and video services used one setting.
  media?: 'demo' | 'gemini'
  portrait: string
  shotLength: number
  messages: ProjectMessage[]
  scriptReview?: ReviewQueue
}
export type Task = 'outline' | 'body' | 'analyze' | 'shots'
