import type { Config, status } from '../server/providers.ts'
import type { CustomImageStatus } from './customImage.ts'
import type { CustomVideoStatus } from './customVideo.ts'
import { isTimeout } from './timeouts.ts'
import { isTextCLI, type ComfyStatus, type ModelOption, type Provider, type TextCLI } from './types.ts'

type Providers = Awaited<ReturnType<typeof status>>
export type ApiSection = 'imageApi' | 'videoApi'
export type Connections = {
  desktop?: boolean
  automation?: boolean
  media?: {
    frameInspector?: boolean
    antigravityImage?: boolean
    codexImage?: boolean
    comfyui?: ComfyStatus
    customImage?: CustomImageStatus
    customVideo?: CustomVideoStatus
  }
  catalog?: Partial<Record<Exclude<Provider, 'demo'>, ModelOption[]>>
  // Older services may not advertise the two new CLI adapters.
  providers: Omit<Providers, TextCLI> & Partial<Pick<Providers, TextCLI>>
  models: Pick<Config, 'codexModel' | 'deepseekModel' | 'geminiModel' | 'imageModel' | 'videoModel'>
  preferGeminiCli?: boolean
  textTimeoutMinutes?: number
  keys: { gemini: boolean; deepseek: boolean }
}
export function loginPending(id: Provider, connections?: Connections) {
  return isTextCLI(id) && !!connections?.providers[id]?.unverified
}
export function canUse(id: Provider, connections?: Connections) {
  return id === 'demo' || !!connections?.providers[id]?.ready || loginPending(id, connections)
}
export async function api<T = string>(path: string, data: unknown = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  })
  const result = await response.json()
  if (!response.ok || result.error) throw new Error(result.error || '本地服务响应异常。')
  return result.value
}
export function message(e: unknown) {
  if (isTimeout(e)) return '任务等待超时，请检查网络和模型服务状态后重试。'
  return e instanceof Error ? e.message : '操作失败，请重试。'
}
