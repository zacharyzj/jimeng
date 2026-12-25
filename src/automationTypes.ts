import type { Connections } from './api.ts'
import type { Project } from './types.ts'

export const workflowActions = [
  'generate_script',
  'generate_storyboard',
  'generate_assets',
  'generate_voice',
  'generate_frames',
  'generate_video',
  'review_shot',
  'repair_shot',
  'generate_audio',
  'postprocess',
  'export_episode',
  'auto_direct',
] as const
export type WorkflowAction = (typeof workflowActions)[number]
export type WorkflowEffect = 'upscale' | 'interpolate' | 'deflicker' | 'keep' | 'lipsync'
export type WorkflowRequest = {
  action: WorkflowAction
  requestId: string
  projectId: string
  episode: number
  shot?: number
  overwrite?: boolean
  instruction?: string
  maxRetries?: 0 | 1
  effects?: WorkflowEffect[]
  subtitles?: boolean
  autoCast?: boolean
}
export type WorkflowContext = {
  request: WorkflowRequest
  connections?: Connections
  signal: AbortSignal
  progress: (label: string) => void
  note: (text: string) => void
  done: (key: string) => boolean
  save: (p: Project, label: string) => Promise<void>
  checkpoint: (p: Project, key: string, label: string) => Promise<void>
  exportFile: (blob: Blob, filename: string) => Promise<void>
}
export type JobState = 'queued' | 'running' | 'pausing' | 'paused' | 'blocked' | 'completed'
export type WorkflowJob = {
  jobId: string
  request: WorkflowRequest
  state: JobState
  created: number
  updated: number
  base: number
  shotId?: string
  progress: string
  error?: string
  output?: string
  keys: string[]
  notes: string[]
  elapsedMs: number
  stages: WorkflowAction[]
}
export type WorkflowLedger = {
  createdBy?: { requestId: string; fingerprint: string }
  jobs: WorkflowJob[]
}
export type Access = { scope: string; write: boolean; external: boolean; overwrite: boolean }
