import { api } from './api.ts'
import type { FaceMatchResult } from './faceMatch.ts'
import type { Mouth } from './sound.ts'
import type { Asset, Reference } from './types.ts'

type Crop = { x: number; y: number; w: number; h: number }
type Card = { detail: Crop; full: Crop }

// The local detector returns normalized lip centres and mouth spans, not face
// boxes. Use them to confirm the layout before taking any part of a sheet.
export function faceCardLayout(w: number, h: number, faces: Mouth[], portrait: string): Card | undefined {
  if (Math.min(w, h) < 320 || !faces.length) return
  const [lead, ...others] = [...faces].sort((a, b) => b.width - a.width)
  if (!faces.every((f) => f.x > 0 && f.x < 1 && f.y > 0 && f.y < 1 && f.width > 0 && f.width < 0.45)) return
  if (w / h >= 1.4 && w / h <= 2.2) {
    // Wide cards are a large left bust followed by front / profile / back.
    // A headless wardrobe may have only the bust. A missing or ambiguous
    // portrait must never cause a fallback to a small side view or clothing.
    if (
      lead.x < 0.13 ||
      lead.x > 0.31 ||
      lead.y < 0.23 ||
      lead.y > 0.58 ||
      lead.width < 0.027 ||
      others.some((f) => f.width > lead.width * 0.65 || f.x < 0.38 || f.y > 0.25)
    )
      return
    const front = others.filter((f) => f.x > 0.42 && f.x < 0.59 && f.y > 0.045)
    if (front.length !== 1 && !(portrait.includes('无头') && !others.length)) return
    const center = front[0]?.x ?? 0.5
    const left = Math.max(0.385, center - 0.1)
    const right = Math.min(0.69, center + 0.11)
    if (center - left < 0.08 || others.some((f) => f !== front[0] && f.x < right + 0.02)) return
    const width = 0.29
    const x = Math.max(0, Math.min(lead.x - width / 2, 0.21 - width / 2, left - width))
    if (lead.x - x < 0.08 || x + width - lead.x < 0.07) return
    return {
      detail: { x: x * w, y: 0, w: width * w, h: Math.max(0.76, lead.y + 0.24) * h },
      full: { x: left * w, y: 0, w: (right - left) * w, h },
    }
  }
  // A single full-length drawing needs a detected face near the top. Keep
  // the whole drawing on the right. Don't crop candid or ambiguous uploads.
  if (
    w > h ||
    others.length ||
    lead.x < 0.25 ||
    lead.x > 0.75 ||
    lead.y < 0.05 ||
    lead.y > 0.29 ||
    lead.width > 0.1 ||
    lead.width * w < 10
  )
    return
  const size = Math.min(w, Math.max(w * 0.3, lead.width * w * 10, lead.y * h * 1.65))
  return {
    detail: { x: Math.max(0, Math.min(w - size, lead.x * w - size / 2)), y: 0, w: size, h: size },
    full: { x: 0, y: 0, w, h },
  }
}

const cards = new WeakMap<Asset, { source: string; portrait: string; result?: string }>()

async function renderCard(source: string, portrait: string, signal: AbortSignal) {
  const image = new Image()
  image.src = source
  await image.decode()
  signal.throwIfAborted()
  const w = image.naturalWidth,
    h = image.naturalHeight
  if (Math.min(w, h) < 320) return
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  try {
    const scale = Math.min(1, 1280 / Math.max(w, h))
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(h * scale)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    // Same CPU-only detector as lip sync. Supply no names, other assets,
    // script, provider credentials or references to the director.
    const { faces } = await api<FaceMatchResult>(
      'face-match',
      {
        frame: canvas.toDataURL('image/jpeg', 0.92),
        names: [],
        cast: [],
        description: '',
        references: [],
      },
      signal,
    )
    signal.throwIfAborted()
    const card = faceCardLayout(w, h, faces, portrait)
    if (!card) return
    const { detail, full } = card
    canvas.height = Math.min(1024, h)
    const split = Math.round((canvas.height * detail.w) / detail.h)
    canvas.width = split + Math.round((canvas.height * full.w) / full.h)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, detail.x, detail.y, detail.w, detail.h, 0, 0, split, canvas.height)
    ctx.drawImage(image, full.x, full.y, full.w, full.h, split, 0, canvas.width - split, canvas.height)
    const data = canvas.toDataURL('image/jpeg', 0.96)
    if (data.startsWith('data:image/jpeg;base64,')) return data
  } finally {
    canvas.width = canvas.height = 0
  }
}

// Enhance only character images that have already passed the current
// provider's consent, visibility and slot limits. Never add an attachment.
export async function frameInputs(refs: Reference[], picked: Asset[], portrait: string, signal: AbortSignal) {
  const images = refs.slice()
  const notes: string[] = []
  for (const [i, ref] of refs.entries()) {
    signal.throwIfAborted()
    if (
      typeof Image === 'undefined' ||
      typeof document === 'undefined' ||
      ref.type !== 'image' ||
      !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]/.test(ref.data)
    )
      continue
    const asset = picked.find(
      (a) => a.kind === 'character' && !a.imageOutdated && a.name === ref.name && a.image === ref.data,
    )
    if (!asset) continue
    let cached = cards.get(asset)
    if (cached?.source !== ref.data || cached.portrait !== portrait) {
      try {
        const result = await renderCard(ref.data, portrait, signal)
        signal.throwIfAborted()
        cached = { source: ref.data, portrait, result }
        cards.set(asset, cached)
      } catch {
        // Detection is optional. A missing local component or undecodable
        // image must not block an otherwise valid storyboard request.
        signal.throwIfAborted()
        continue
      }
    }
    if (!cached.result) continue
    images[i] = { ...ref, data: cached.result }
    notes.push(
      '图' +
        (i + 1) +
        '「' +
        asset.name +
        '」左侧为脸部特写，右侧仅参考全身服饰与比例。两者属于同一造型，保持分镜景别，不照搬分栏。',
    )
  }
  return { images, notes }
}
