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
export type ComfyVideoModel =
  'wan2.2-ti2v-5b' | 'wan2.2-i2v-a14b-q4-k-m' | 'wan2.2-s2v-14b-fp8' | 'minimax-h3-i2v-int8'
export type ComfyModelStatus = {
  ready: boolean
  detail: string
  port?: number
  firstLast?: boolean
  wanDeltas?: boolean
  h3Audio?: boolean
  soundOptimized?: boolean
}
export type ComfyStatus = {
  ready: boolean
  detail: string
  port?: number
  model?: string
  canStart?: boolean
  canStart14?: boolean
  canStartSound?: boolean
  canStartH3?: boolean
  localRuns?: boolean
  lightx2v?: ComfyModelStatus
  images?: Partial<Record<ComfyImageModel, ComfyModelStatus>>
  videos?: Partial<Record<ComfyVideoModel, ComfyModelStatus>>
}
export type MediaAgent = { provider: MediaProvider; model?: string; resolution?: string; lightx2v?: boolean }
export type ShotTier = 'standard' | 'premium'
export type MediaAgents = Record<MediaKind, MediaAgent> & { premiumVideo?: MediaAgent }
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
  directorTier?: ShotTier
  tierReason?: string
  tierOverride?: ShotTier
  id: string
  scene: string
  characters: string[]
  camera: string
  description: string
  cues?: import('./shotTimeline.ts').ActionCue[]
  lastApproved?: Partial<Shot>
  takeState?: 'approved' | 'pending' | 'rejected' | 'uncertain'
  renderRun?: import('./localTake.ts').RenderRun
  takeHistory?: import('./localTake.ts').TakeRecord[]
  pendingRun?: import('./localTake.ts').RenderRun
  alternative?: Partial<Shot>
  sourceTake?: string
  expectation?: string
  transition?: string
  beatCue?: string
  voiceDirection?: string
  intonation?: string
  dialogue: string
  seconds: number
  video?: Blob
  videoSource?: 'demo' | 'comfyui' | 'gemini' | 'customVideo'
  // A14B only. Absence follows the project. The rendered clip may still use
  // a different mode until the next successful retake.
  lightx2v?: boolean
  videoLightx2v?: boolean
  videoWanEnd?: boolean
  videoWanCue?: string
  // Input choices and actual render conditions are deliberately independent.
  s2v?: {
    pose?: Blob
    poseSeconds?: number
    poseRatio?: string
    poseSource?: Blob
    tailFrames?: 5 | 13
    hideEyeEars?: boolean
    speechStrength?: number
    poseStrength?: number
    continuity?: 'auto' | 'previous' | 'off'
  }
  videoS2V?: { speech: boolean; pose: boolean; motion: boolean; speechStrength: number; poseStrength: number }
  videoReceipt?: string
  videoPrompt?: string
  direction?: import('./videoDirector.ts').VideoDirection
  draftDirection?: import('./videoDirector.ts').VideoDirection
  quality?: import('./videoReview.ts').VideoQuality
  audit?: import('./directorReview.ts').Audit
  videoOutdated?: boolean
  firstFrame?: string
  keyFrame?: string
  // Explicit endpoint for A14B only. A storyboard key frame is often mid-action.
  wanEndFrame?: string
  storyFirst?: boolean
  framesOutdated?: boolean
  autoFrameKey?: string
  frameReview?: import('./firstFrameReview.ts').FirstFrameReport
  dubbing?: import('./sound.ts').Dubbing
  autoTiming?: boolean
  timingVision?: boolean
  timing?: import('./sound.ts').TimingReport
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
        field:
          | 'camera'
          | 'description'
          | 'expectation'
          | 'transition'
          | 'beatCue'
          | 'voiceDirection'
          | 'intonation'
          | 'scene'
          | 'dialogue'
          | 'seconds'
          | 'characters'
        originalVideoPrompt?: string
        tierSuggestion?: { directorTier: ShotTier; tierReason: string }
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
  sourceProjectId?: string
  cutId?: string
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
  wanRouting?: boolean
  routeH3Action?: boolean
  h3Continuity?: boolean
  h3Audio?: boolean
  wanRework?: boolean
  simpleScenes?: boolean
  storyFrames?: boolean
  // Projects saved before separate image and video services used one setting.
  media?: 'demo' | 'gemini'
  portrait: string
  shotLength: number
  episodeMinutes?: number
  audioPlan?: import('./audioVideo.ts').AudioPlan
  messages: ProjectMessage[]
  scriptReview?: ReviewQueue
}
export type Task = 'outline' | 'body' | 'analyze' | 'shots'
