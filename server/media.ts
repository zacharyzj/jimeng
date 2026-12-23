import { acceptsMediaModel, comfyVideoModels, geminiMediaModels, wan14Model, wanModel } from '../src/media.ts'
import type { MediaKind } from '../src/types.ts'
import { agyImageAvailable } from './agy-media.ts'
import { codexImageAvailable } from './codex-media.ts'
import { cliStatus, findCLI } from './cli.ts'

export type MediaRequest = { provider?: unknown; model?: unknown; resolution?: unknown; lightx2v?: unknown }

// Older clients omitted provider and could only submit Gemini requests.
// Never switch from an explicitly selected service to one with different billing.
export function checkedMedia(kind: MediaKind, request: MediaRequest) {
  const { provider = 'gemini', model = '', resolution = '' } = request
  if (
    request.lightx2v !== undefined &&
    (typeof request.lightx2v !== 'boolean' ||
      kind !== 'video' ||
      provider !== 'comfyui' ||
      model !== wan14Model.id)
  )
    throw Error('LightX2V 仅适用于 Wan 2.2 I2V A14B。')
  if (
    provider !== 'gemini' &&
    !(kind === 'image' && (provider === 'antigravity' || provider === 'codex' || provider === 'custom')) &&
    provider !== 'comfyui'
  ) {
    throw Error(kind === 'image' ? '所选服务不支持图片生成。' : '所选服务不支持视频生成。')
  }
  if (typeof model !== 'string' || typeof resolution !== 'string') throw Error('媒体设置格式不正确。')
  if (provider === 'custom') {
    if (model || resolution) throw Error('自定义图片 API 请在模型接入中配置。')
  } else if (provider === 'antigravity' || provider === 'codex') {
    if (model || resolution) throw Error('CLI 使用内置图片工具，不能单独指定图片模型或分辨率。')
  } else if (provider === 'comfyui') {
    if (kind === 'image') {
      if (resolution || (model && model !== 'z-image-turbo' && model !== 'flux-2-klein-4b'))
        throw Error('请选择 Z-Image Turbo 或 FLUX.2 Klein 4B，图片尺寸随画幅确定。')
      return { provider, model: model || 'z-image-turbo', resolution: undefined } as const
    }
    const selected = comfyVideoModels.find((item) => item.id === (model || wanModel.id))
    if (!selected) throw Error('请选择 Wan 2.2 TI2V 5B 或 I2V A14B Q4_K_M。')
    if (resolution && !selected.resolutions.includes(resolution)) throw Error('本机视频支持 480p 或 720p。')
  } else {
    if (model && !acceptsMediaModel(kind, model)) throw Error('请选择对应类型的媒体模型。')
    const selected = geminiMediaModels[kind].find((m) => m.id === model)
    if (resolution && !selected?.resolutions.includes(resolution)) throw Error('所选模型不支持此分辨率。')
  }
  return { provider, model: model || undefined, resolution: resolution || undefined } as const
}

// Only query the tool inventory after the CLI has confirmed a local login.
// Concurrent login checks across status, model discovery and media share one probe.
export async function antigravityImageCommand(force = false) {
  const started = Date.now()
  const command = findCLI('antigravity')
  if (!command || !(await cliStatus('antigravity')).ready) return
  if (await agyImageAvailable(command, force, started)) return command
}

export async function codexImageCommand(force = false) {
  const command = findCLI('codex')
  if (command && (await codexImageAvailable(command, force))) return command
}
