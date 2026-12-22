import { api } from './api.ts'
import { demoResult } from './demo.ts'
import { readDataURL } from './importFiles.ts'
import { previewImage, previewVideo } from './preview.ts'
import { assetsForShot, buildPrompt, imagePrompt, parseResult, videoPrompt } from './skills.ts'
import { hasBody, record } from './project.ts'
import { isTextCLI, type Asset, type Project, type Provider, type Reference, type Task } from './types.ts'

export type Action = Task | 'image' | 'video'
export type Step = { action: Action; index: number; id?: string; label: string }

export function providerFor(p: Project, action: Action): Provider {
  if (action === 'image' || action === 'video') return p.media || 'demo'
  return p.agents[action === 'analyze' ? 'analyst' : action === 'shots' ? 'director' : 'writer']
}

export function steps(p: Project, action: Action, index: number, id?: string, all = false): Step[] {
  if (action === 'image') {
    return p.assets
      .filter((a) => (id ? a.id === id : !a.image))
      .map((a) => ({
        index,
        action,
        id: a.id,
        label: '制作 ' + [a.name, a.variant].filter(Boolean).join(' · '),
      }))
  }
  if (action === 'video') {
    return p.episodes[index].shots.flatMap((s, i) =>
      (id ? s.id === id : !s.video)
        ? [
            {
              index,
              action,
              id: s.id,
              label: '第 ' + (index + 1) + ' 集 · 镜头 ' + (i + 1),
            },
          ]
        : [],
    )
  }
  if (action === 'outline' || action === 'analyze')
    return [{ index, action, label: action === 'outline' ? '生成剧本大纲' : '分析全剧资产' }]
  return p.episodes.flatMap((e, i) => {
    if (all ? (action === 'body' ? hasBody(e) : e.shots.length > 0) : i !== index) return []
    return [{ index: i, action, label: '第 ' + (i + 1) + ' 集' + (action === 'body' ? '正文' : '分镜') }]
  })
}

async function styleRef(p: Project): Promise<Reference> {
  const url = p.style.image
  const data = url.startsWith('data:') ? url : await readDataURL(await (await fetch(url)).blob())
  return { type: 'image', name: '风格参考', data }
}
const visualRef = (a: Asset): Reference => ({ name: a.name, type: 'image', data: a.image! })

// Limit only the copies sent for generation. Original uploads remain intact.
async function mediaRefs(refs: Reference[]) {
  const limit = 16 * 1024 * 1024
  if (refs.reduce((n, r) => n + r.data.length, 0) <= limit) return refs
  const resized: Reference[] = []
  for (const ref of refs) {
    if (ref.data.length < limit / refs.length) {
      resized.push(ref)
      continue
    }
    const img = new Image()
    img.src = ref.data
    await img.decode()
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1440 / Math.max(img.width, img.height))
    canvas.width = Math.max(1, Math.round(img.width * scale))
    canvas.height = Math.max(1, Math.round(img.height * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    resized.push({ ...ref, data: canvas.toDataURL('image/jpeg', 0.88) })
  }
  if (resized.reduce((n, r) => n + r.data.length, 0) > limit)
    throw Error('参考图过大，请压缩 ' + resized.map((r) => r.name).join('、'))
  return resized
}

async function videoBlob(data: string) {
  if (!/^data:video\/(mp4|webm);base64,/.test(data)) throw Error('未收到可用的视频文件。')
  return (await fetch(data)).blob()
}

async function produce(
  p: Project,
  step: Step,
  instruction: string,
  signal: AbortSignal,
): Promise<Partial<Project>> {
  const { action, index, id } = step
  const provider = providerFor(p, action)
  if (action === 'image') {
    const asset = p.assets.find((a) => a.id === id)!
    const portrait = asset.kind === 'character' && p.portrait.includes('三视图')
    const ratio = portrait ? '16:9' : asset.kind === 'character' ? '3:4' : p.ratio
    const previous =
      asset.kind === 'character'
        ? p.assets.find((a) => a.kind === 'character' && a.name === asset.name && a.id !== id && a.image)
        : null
    const image =
      provider === 'demo'
        ? await previewImage(p, asset)
        : await api(
            'image',
            {
              prompt: imagePrompt(p, asset) + '\n' + instruction,
              ratio,
              refs: await mediaRefs([await styleRef(p), ...(previous ? [visualRef(previous)] : [])]),
            },
            signal,
          )
    return { assets: p.assets.map((a) => (a.id === id ? { ...a, image } : a)) }
  }
  if (action === 'video') {
    const episode = p.episodes[index]
    const shot = episode.shots.find((s) => s.id === id)!
    const refs = assetsForShot(p, shot)
      .filter((a) => a.image)
      .slice(0, 6)
      .map(visualRef)
    const video =
      provider === 'demo'
        ? await previewVideo(p, shot, signal)
        : await api(
            'video',
            {
              prompt: videoPrompt(p, shot) + '\n' + instruction,
              ratio: p.ratio,
              seconds: shot.seconds,
              refs: await mediaRefs(refs.length ? refs : [await styleRef(p)]),
            },
            signal,
          ).then(videoBlob)
    const shots = episode.shots.map((s) => (s.id === id ? { ...s, video } : s))
    return { episodes: p.episodes.map((e, i) => (i === index ? { ...e, shots } : e)) }
  }
  if (provider === 'demo') {
    await new Promise((resolve) => setTimeout(resolve, 60))
    return demoResult(p, action, index, instruction)
  }
  // Keep the original uploads in the project. Exclude even their file names
  // from the prompt when using a text-only CLI.
  const input = isTextCLI(provider) ? { ...p, references: p.references.filter((r) => r.type === 'text') } : p
  const prompt = buildPrompt(input, action, index, instruction)
  const refs =
    action === 'outline' || action === 'body' ? input.references.filter((r) => r.type !== 'text') : []
  return parseResult(p, action, index, await api('text', { provider, prompt, refs }, signal))
}

// Commit one successful step at a time. A retry can target just the unfinished work.
export async function perform(p: Project, step: Step, instruction: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const result = await produce(p, step, instruction, signal)
  signal.throwIfAborted()
  const next = { ...p, ...result }
  if (step.action === 'shots') {
    const e = next.episodes[step.index]
    next.episodes[step.index] = { ...e, shotSource: e.body }
  }
  if (step.action === 'analyze') {
    next.stale = false
    // Reuse images only for unchanged descriptions.
    next.assets = next.assets.map((a) => {
      const old = p.assets.find(
        (b) =>
          b.kind === a.kind &&
          b.name === a.name &&
          b.variant === a.variant &&
          a.description === b.description,
      )
      return old ? { ...a, image: old.image } : a
    })
  }
  if (step.action === 'body' && p.assets.length) next.stale = true
  return step.action === 'body' || step.action === 'outline' ? record(next, step.label) : next
}
