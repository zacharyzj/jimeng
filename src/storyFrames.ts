import { api } from './api.ts'
import { frameDescription, framePrompt, frameReferenceHint, frameReferences } from './autoFrame.ts'
import { frameInputs } from './faceCard.ts'
import { mediaRefs } from './generate.ts'
import { readDataURL } from './importFiles.ts'
import { acceptsMediaModel, comfyImageModels, mediaAgent } from './media.ts'
import { videoContext } from './shotDesign.ts'
import { sharedScene } from './sceneContinuity.ts'
import type { Asset, Project, Reference, Shot } from './types.ts'

const roles = { character: '角色', scene: '场景', prop: '道具' }

function imageData(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]/.test(value)
}

async function styleImage(image: string, signal: AbortSignal) {
  if (imageData(image)) return image
  // Only read bundled artwork. A project cannot direct the app to fetch an arbitrary URL.
  if (!/^\/styles\/\d+\.jpg$/.test(image) || typeof FileReader === 'undefined') return
  const response = await fetch(image, { signal })
  if (!response.ok) throw Error('无法读取本机风格参考图，请检查画面风格。')
  return readDataURL(await response.blob())
}

function design(asset: Asset) {
  return roles[asset.kind] + ' · ' + [asset.name, asset.variant, asset.description].filter(Boolean).join('，')
}

// A first frame establishes the blocking. A key frame captures the salient beat
// of that same shot, which need not be the last pose.
export async function drawStoryFrame(
  p: Project,
  index: number,
  shot: Shot,
  kind: 'first' | 'key',
  signal: AbortSignal,
  customImageReferences: boolean,
  instruction = '',
): Promise<string> {
  signal.throwIfAborted()
  const agent = mediaAgent(p, 'image')
  if (agent.provider === 'demo') throw Error('请先在图片生成中选择可用的图片服务，离线预演不能绘制分镜。')
  if (agent.provider === 'customVideo') throw Error('所选服务不支持图片生成。')
  if (
    (agent.provider === 'comfyui' && !comfyImageModels.some((m) => m.id === agent.model)) ||
    (agent.provider === 'gemini' && agent.model && !acceptsMediaModel('image', agent.model))
  )
    throw Error('请在图片生成中选择可用的图片模型。')
  const allowRefs =
    (agent.provider !== 'custom' || customImageReferences === true) &&
    (agent.provider !== 'comfyui' || agent.model === 'flux-2-klein-4b')
  const { shot: visible, designs } = videoContext(p, shot, index, instruction)
  const description = [
    frameDescription(p, visible, instruction, kind),
    ...designs.map(design),
    '以本镜动作与机位为准，沿用所选画风。只画本镜可见的角色、场景与道具，保持视线、动作接触点和空间关系准确。',
  ].join('\n')
  const refs: Reference[] = []
  const hints: string[] = []
  const picked: Asset[] = []
  if (allowRefs) {
    if (kind === 'key' && imageData(shot.firstFrame)) {
      refs.push({ type: 'image', name: '镜头首帧', data: shot.firstFrame })
      hints.push('图1为本镜首帧。保持脸型、衣着、光线和空间方位连贯，按分镜推进动作与景别，不照抄起始姿势。')
    }
    const shared = sharedScene(p, visible)
    const candidates = frameReferences(visible, designs, shared)
    // With the start pose already supplied the remaining slot anchors the set.
    if (shared && refs.length) candidates.sort((a, b) => Number(b.kind === 'scene') - Number(a.kind === 'scene'))
    for (const asset of candidates) {
      if (refs.length === 2) break
      if (!imageData(asset.image) || refs.some((r) => r.data === asset.image)) continue
      refs.push({ type: 'image', name: asset.name, data: asset.image })
      picked.push(asset)
      if (kind === 'key') hints.push(frameReferenceHint(asset, refs.length))
    }
    if (refs.length < 2) {
      const style = await styleImage(p.style.image, signal)
      if (imageData(style) && !refs.some((r) => r.data === style)) {
        refs.push({ type: 'image', name: '风格参考', data: style })
        hints.push('图' + refs.length + '仅供参考画风与配色，不沿用其中的人物或情节。')
      }
    }
  }
  const { images, notes } = await frameInputs(refs, picked, p.portrait, signal)
  const prompt = [
    kind === 'first'
      ? framePrompt(description, picked)
      : [
          '绘制一张剧情关键帧，选取本镜动作或情绪最鲜明的关键瞬间，无需等到动作结束。静态镜头保持原有构图，不添加新事件。',
          description,
          '严格保持出镜人数，群像避免重复脸。单幅电影画面，不要拼贴、三视图、文字、字幕或水印。',
        ].join('\n'),
    ...hints,
    ...notes,
  ].join('\n')
  signal.throwIfAborted()
  const references = await mediaRefs(images)
  signal.throwIfAborted()
  const frame = await api('image', { ...agent, prompt, ratio: p.ratio, refs: references }, signal)
  signal.throwIfAborted()
  if (!imageData(frame)) throw Error('未收到可用的分镜图片。')
  return frame
}
