import { characterComposition, visualContext } from './skills.ts'
import type { Asset, Project } from './types.ts'

type Axis = 'x' | 'y'

export function canPairOutfits(first: Asset, second: Asset): boolean {
  return (
    first.kind === 'character' &&
    second.kind === 'character' &&
    first.id !== second.id &&
    !!first.name.trim() &&
    first.name.trim() === second.name.trim() &&
    !!first.variant.trim() &&
    !!second.variant.trim() &&
    first.variant.trim() !== second.variant.trim()
  )
}

function outfit({ variant, description }: Asset) {
  return { 造型: variant, 外观与服饰: description }
}

export function outfitSheet(
  p: Project,
  first: Asset,
  second: Asset,
): { prompt: string; ratio: string; axis: Axis } {
  if (!canPairOutfits(first, second)) throw Error('合图需要同一角色的两套不同造型，请检查姓名和造型名。')
  const single = !p.portrait.includes('三视图')
  const ratio = single ? '4:3' : '1:1'
  const prompt = [
    '只生成一张同一角色的双造型设定图。',
    single
      ? '整图为 4:3 横图，沿垂直中线分成左右等宽两格，左格和右格各占 50% 宽度。'
      : '整图为 1:1 方图，沿水平中线分成上下等高两格，上格和下格各占 50% 高度。',
    '每格都必须独立完成以下构图。' + characterComposition(p),
    '两格是同一个人，保持脸型、五官、肤色、身形和画面比例一致。按各格设定分别换装，服饰配件不得混用。',
    '系统将沿正中线裁开。人物、衣摆、配件和阴影完整留在各自格内，中线两侧留少量纯色背景。不要画分隔线、边框、文字、标注或水印。',
    JSON.stringify({
      ...visualContext(p, ratio),
      角色: first.name,
      [single ? '左格' : '上格']: outfit(first),
      [single ? '右格' : '下格']: outfit(second),
    }),
  ].join('\n')
  return { prompt, ratio, axis: single ? 'x' : 'y' }
}

export async function splitOutfitSheet(data: string, axis: Axis): Promise<[string, string]> {
  const invalid = '合图无法读取，请改为逐张生成。'
  if (!/^data:image\/(png|jpeg|webp);base64,\S/i.test(data)) throw Error(invalid)
  const image = new Image()
  try {
    image.src = data
    await image.decode()
  } catch {
    throw Error(invalid)
  }
  const { naturalWidth: width, naturalHeight: height } = image
  // Some providers approximate the requested aspect ratio. Reject a different
  // layout rather than cutting two portrait views out of a stacked sheet.
  const aspect = width / height
  const w = axis === 'x' ? Math.floor(width / 2) : width
  const h = axis === 'y' ? Math.floor(height / 2) : height
  if (Math.min(w, h) < 128) throw Error('合图尺寸过小，请改为逐张生成。')
  if (axis === 'x' ? aspect < 1.1 || aspect > 1.8 : aspect < 0.85 || aspect > 1.18)
    throw Error('合图画幅与所选排版不符，请改为逐张生成。')

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  try {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error()
    const crop = (x: number, y: number) => {
      ctx.clearRect(0, 0, w, h)
      ctx.drawImage(image, x, y, w, h, 0, 0, w, h)
      const png = canvas.toDataURL('image/png')
      if (!png.startsWith('data:image/png;base64,')) throw Error()
      return png
    }
    // Anchor both halves at the outer edges. With an odd dimension only the
    // one-pixel center seam is omitted. No resampling or overlap.
    return [crop(0, 0), crop(width - w, height - h)]
  } catch {
    throw Error('合图拆分失败，请改为逐张生成。')
  } finally {
    canvas.width = 0
  }
}
