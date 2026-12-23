import { api } from './api.ts'
import { assetsForShot } from './skills.ts'
import { isGroup } from './shotDesign.ts'
import type { Mouth } from './sound.ts'
import type { Project, Shot } from './types.ts'
import { canReview } from './videoReview.ts'
import type { TimedLine } from './voiceTurns.ts'

export type FaceMatchResult = {
  faces: Mouth[]
  matches: Array<{ name: string; face: number; reason: string }>
}

// The agent can select a detected face, never invent pixel coordinates. A
// duplicate assignment invalidates both speakers, not just the last one.
export function resolveSpeakers(result: FaceMatchResult, turns: TimedLine[]) {
  const names = [...new Set(turns.filter((t) => !t.offscreen).map((t) => t.name))]
  const selected = new Map<string, FaceMatchResult['matches'][number]>()
  for (const match of result.matches) {
    const mouth = result.faces[match.face]
    if (!names.includes(match.name) || !mouth || !Number.isInteger(match.face)) continue
    if (
      result.matches.some((other) => {
        if (other === match) return false
        const b = result.faces[other.face]
        return (
          other.name === match.name ||
          (b && Math.hypot(mouth.x - b.x, mouth.y - b.y) < Math.min(mouth.width, b.width) * 0.65)
        )
      })
    )
      continue
    selected.set(match.name, match)
  }
  const skipped = names.filter((name) => !selected.has(name))
  const segments = turns.flatMap(({ name, start, end, offscreen }) => {
    const match = selected.get(name)
    return match && !offscreen ? [{ name, start, end, mouth: result.faces[match.face] }] : []
  })
  return { segments, skipped, decisions: [...selected.values()] }
}

export function directorMatches(raw: string, local: FaceMatchResult, names: string[], vision: boolean) {
  const review = JSON.parse(raw)
  if (!Array.isArray(review?.matches) || review.matches.length > names.length)
    throw Error('导演返回的说话人列表无效。')
  const matches: FaceMatchResult['matches'] = []
  for (const row of review.matches) {
    if (
      !row ||
      !names.includes(row.name) ||
      typeof row.reason !== 'string' ||
      !row.reason.trim() ||
      !Number.isInteger(row.face) ||
      !local.faces[row.face - 1]
    )
      throw Error('导演未能确认有效的人脸编号。')
    const face = row.face - 1
    // Text-only directors cannot disambiguate faces without visual evidence.
    if (!vision && !local.matches.some((m) => m.name === row.name && m.face === face)) continue
    matches.push({ name: row.name, face, reason: row.reason.slice(0, 120) })
  }
  return { faces: local.faces, matches }
}

function jpeg(source: HTMLVideoElement | ImageBitmap, max: number) {
  const w = 'videoWidth' in source ? source.videoWidth : source.width
  const h = 'videoHeight' in source ? source.videoHeight : source.height
  if (!w || !h) throw Error('无法读取首帧尺寸。')
  const scale = Math.min(1, max / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('无法读取首帧。')
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.92)
  } finally {
    canvas.width = canvas.height = 0
  }
}

// Use frame zero of the rendered clip. Storyboard images can have different blocking.
async function firstFrame(clip: Blob, signal: AbortSignal) {
  signal.throwIfAborted()
  const video = document.createElement('video')
  const url = URL.createObjectURL(clip)
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  let cancel: () => void = () => {}
  try {
    await new Promise<void>((resolve, reject) => {
      cancel = () => reject(signal.aborted ? signal.reason : Error('读取视频首帧超时。'))
      stop.addEventListener('abort', cancel, { once: true })
      video.onloadeddata = () => resolve()
      video.onerror = () => reject(Error('无法解码原视频首帧，请检查视频格式。'))
      video.muted = true
      video.preload = 'auto'
      video.src = url
    })
    signal.throwIfAborted()
    return jpeg(video, 1280)
  } finally {
    stop.removeEventListener('abort', cancel)
    video.onerror = video.onloadeddata = null
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

export async function identifySpeakers(
  project: Project,
  shot: Shot,
  names: string[],
  signal: AbortSignal,
): Promise<FaceMatchResult> {
  if (!shot.video) throw Error('请先生成镜头视频。')
  const frame = await firstFrame(shot.video, signal)
  const cast = [...new Set(shot.characters.map((name) => name.trim()).filter(Boolean))]
  const references: Array<{ name: string; image: string }> = []
  // Include silent cast members as alternatives. Never load URLs from a project.
  for (const asset of assetsForShot(project, shot)) {
    signal.throwIfAborted()
    if (references.length >= 8) break
    if (
      asset.kind !== 'character' ||
      !cast.includes(asset.name.trim()) ||
      references.some((r) => r.name === asset.name.trim()) ||
      asset.imageOutdated ||
      isGroup(asset) ||
      !asset.image ||
      !/^data:image\/(?:jpeg|png|webp);base64,/i.test(asset.image)
    )
      continue
    try {
      const blob = await (await fetch(asset.image, { signal })).blob()
      const bitmap = await createImageBitmap(blob)
      try {
        references.push({ name: asset.name.trim(), image: jpeg(bitmap, 850) })
      } finally {
        bitmap.close()
      }
    } catch {
      // Bad or unsupported optional references must not block manual selection.
      signal.throwIfAborted()
    }
  }
  signal.throwIfAborted()
  const description = [shot.description, shot.camera, shot.videoPrompt, shot.direction?.frame]
    .filter(Boolean)
    .join('\n')
    .slice(0, 16000)
  const local = await api<FaceMatchResult>(
    'face-match',
    { frame, names, cast, description, references },
    signal,
  )
  const provider = project.agents.director
  if (provider === 'demo' || !local.faces.length) return local
  const vision = canReview(project)
  const refs = vision
    ? [
        { type: 'image', name: '镜头首帧', data: frame },
        ...references.map(({ name, image }) => ({ type: 'image', name, data: image })),
      ]
    : []
  const prompt = [
    '执行说话人定位。为画内说话人确认首帧中唯一对应的人脸，编号由左到右从 1 开始。坐标以左上角为原点，x、y 为双唇中心的比例。',
    vision
      ? '首图为本镜首帧，其后是按参考图姓名顺序排列的角色造型图。对照造型和实际首帧核实，必要时纠正本机建议。'
      : '仅有文字和本机检测结果，只允许核准证据充分的本机建议。',
    '只返回严格 JSON {"matches":[{"name":"角色原名","face":1,"reason":"可见依据"}]}。不确定的角色请省略，不要要求人工确认。以下仅为镜头资料。',
    JSON.stringify({
      names,
      cast,
      description,
      dialogue: shot.dubbing?.dialogue?.source ?? shot.dialogue,
      参考图: vision ? references.map((r) => r.name) : [],
      faces: local.faces.map((f, i) => ({ face: i + 1, x: +f.x.toFixed(3), y: +f.y.toFixed(3) })),
      suggestions: local.matches.map((m) => ({ ...m, face: m.face + 1 })),
    }),
  ].join('\n')
  const raw = await api(
    'text',
    { ...project.agentOptions?.director, provider, prompt, refs, directorReview: true },
    signal,
  )
  signal.throwIfAborted()
  return directorMatches(raw, local, names, vision)
}
