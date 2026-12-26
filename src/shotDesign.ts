import { assetsForShot } from './shotAssets.ts'
import type { Project, Shot, Asset } from './types.ts'

const formation =
  /群像|群演|众人|一群|人群|队列|队伍|仪仗|分列|两列|列队|(?:[三四五六七八九十百数多3-9]|\d{2,})[位名人]/
const emptyFrame =
  /(?:^|[，。；：、,;:\s]|改为|改成|切到)(?:无人空镜|空镜头?|无人出镜|画面无人)(?:[，。；：、,;:\s]|$)/

export function isGroup(a: Asset) {
  // A named lead can be described as walking through a crowd.
  return (
    a.kind === 'character' &&
    (/群像|群演|群体|队列|队伍|人群|众人|群众|们$/.test(a.name.trim()) ||
      /群像|群演|群体/.test(a.variant + ' ' + a.description))
  )
}

function speaksOnScreen(dialogue: string, name: string) {
  return dialogue.split(/[\n；;]/).some((line) => {
    const part = line.trim()
    if (!part.startsWith(name)) return false
    const cue = part.slice(name.length).match(/^\s*(?:[（(]([^）)]*)[）)])?\s*[:：]/)
    return cue && !/画外|旁白|内心|OS|VO/i.test(cue[1] || '')
  })
}

// The director's episode-level cast may include a speaking lead or a past
// costume absent from this establishing shot. Preserve explicitly staged roles.
export function videoContext(p: Project, shot: Shot, index: number | undefined, instruction: string) {
  const visual = shot.videoPrompt?.trim() || [shot.description, shot.camera].join(' ')
  const visible = [visual, instruction].join(' ')
  const relevant = assetsForShot(p, shot, index, instruction)
  const looks = new Map(relevant.filter((a) => a.kind === 'character').map((a) => [a.name.trim(), a]))
  const group = formation.test(visible) && relevant.some(isGroup)
  const empty = emptyFrame.test(instruction)
  const originallyEmpty = emptyFrame.test(visual)
  const cast = shot.characters.filter((raw) => {
    const name = raw.trim()
    if (empty) return false
    if (instruction.includes(name)) return true
    if (originallyEmpty) return false
    if (!group || visual.includes(name) || speaksOnScreen(shot.dialogue, name)) return true
    const asset = looks.get(name)
    return asset && (isGroup(asset) || (asset.variant.trim() && visible.includes(asset.variant.trim())))
  })
  const names = new Set(cast.map((name) => name.trim()))
  const designs = relevant.filter((a) => a.kind !== 'character' || names.has(a.name.trim()))
  return { shot: { ...shot, characters: cast }, designs }
}
