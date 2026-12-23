import { mediaAgent } from './media.ts'
import { defaultVideoPrompt } from './skills.ts'
import { isGroup, videoContext } from './shotDesign.ts'
import { directionKey, type VideoDirection } from './videoDirector.ts'
import type { Asset, Project, Shot } from './types.ts'

export function frameDescription(p: Project, shot: Shot, instruction = '') {
  return [
    p.ratio + ' 画幅，' + shot.seconds + ' 秒镜头，' + shot.scene,
    shot.videoPrompt?.trim() || defaultVideoPrompt(shot),
    shot.characters.length ? '出镜人物为' + shot.characters.join('、') : '空镜，无人出镜',
    shot.dialogue.trim() && '仅参考对白的情绪和口型，不绘制文字：' + shot.dialogue,
    instruction.trim(),
    p.style.name + '，' + p.style.prompt,
    p.memoryEnabled && p.memory,
  ]
    .filter(Boolean)
    .join('。')
}

export function framePrompt(description: string, picked: Asset[]) {
  const purpose = { character: '只参考人物长相和服饰', scene: '参考环境、光线与空间', prop: '参考道具外观' }
  return [
    '绘制一幅电影剧情首帧，抓住动作已经开始的瞬间，按起始景别与机位构图，给后续动作留出空间。',
    ...picked.map(
      (a, i) =>
        '图' + (i + 1) + purpose[a.kind] + '（' + [a.name, a.variant].filter(Boolean).join(' · ') + '）',
    ),
    description,
    '所有出镜人物自然融入同一场景。群像遵守队形和人数，避免复制同一张脸。不要照搬设定图的姿势或背景，不要三视图、展示架、拼贴、字幕、文字或水印。',
  ].join('\n')
}

export function frameReferences(shot: Shot, designs: Asset[]) {
  const available = designs.filter((a) => a.image && !a.imageOutdated)
  const cast = available.filter((a) => a.kind === 'character')
  const order = shot.characters.map((name) => name.trim())
  cast.sort((a, b) => order.indexOf(a.name.trim()) - order.indexOf(b.name.trim()))
  const scene = available.find((a) => a.kind === 'scene')
  if (cast.length && scene && (cast.some(isGroup) || /远景|全景|群像|队伍/.test(shot.camera))) {
    return [cast[0], scene]
  }
  return [
    ...cast,
    ...available.filter((a) => a.kind === 'scene'),
    ...available.filter((a) => a.kind === 'prop'),
  ].slice(0, 2)
}

// Cache invalidation only. Never persist copies of the base64 references in a shot's key.
function fingerprint(text: string) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return text.length + '-' + (hash >>> 0).toString(36)
}

const images = new WeakMap<Asset, { image: string; key: string }>()
function imageKey(asset: Asset) {
  const image = asset.image!
  const cached = images.get(asset)
  if (cached?.image === image) return cached.key
  const key = fingerprint(image)
  images.set(asset, { image, key })
  return key
}

export function planFrame(
  p: Project,
  shot: Shot,
  instruction: string,
  designs: Asset[],
  direction?: VideoDirection,
) {
  const picked = frameReferences(shot, designs)
  const input = directionKey(p, shot, designs, instruction)
  const current = [direction, shot.draftDirection, shot.direction].find((d) => d?.key === input)
  const directed = current && current.provider !== 'demo'
  const prompt = directed
    ? [
        current.frame,
        ...picked.map(
          (a, i) =>
            'Reference ' +
            (i + 1) +
            ': ' +
            (a.kind === 'scene'
              ? 'match the location, lighting, perspective and prop design. Stage the action described above.'
              : a.kind === 'character'
                ? isGroup(a)
                  ? 'use the costume and headwear on the group of distinct people, not a single portrait.'
                  : 'preserve this character’s face, hair and costume.'
                : 'preserve the appearance of this object.') +
            ' (' +
            a.name +
            ')',
        ),
        'Single cinematic still in the requested style. No design sheets, collages, text or watermarks.',
      ].join('\n')
    : framePrompt(current?.frame ?? frameDescription(p, shot, instruction), picked)
  return {
    prompt,
    picked,
    key: ['klein-v2', input, ...picked.map(imageKey), ...(directed ? [fingerprint(current.frame)] : [])].join(
      '/',
    ),
  }
}

// A batch preview can ask about hundreds of shots in one render. Index each
// immutable episode list once, and skip all planning for missing or manual frames.
const positions = new WeakMap<Project['episodes'], Map<string, number>>()
export function autoFrameKey(p: Project, shot: Shot, instruction: string) {
  let index = positions.get(p.episodes)
  if (!index) {
    index = new Map<string, number>()
    for (const [i, episode] of p.episodes.entries()) for (const s of episode.shots) index.set(s.id, i)
    positions.set(p.episodes, index)
  }
  const context = videoContext(p, shot, index.get(shot.id), instruction)
  return planFrame(p, context.shot, instruction, context.designs).key
}

export function needsAutoFrame(p: Project, shot: Shot, instruction: string): boolean {
  if (!['comfyui', 'customVideo'].includes(mediaAgent(p, 'video').provider)) return false
  if (!shot.firstFrame) return true
  return shot.autoFrameKey !== undefined && shot.autoFrameKey !== autoFrameKey(p, shot, instruction)
}
