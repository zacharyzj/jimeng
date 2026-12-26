import { shotVideoAgent } from './media.ts'
import { beatPrompt } from './actionBeats.ts'
import { stagingNotes } from './directorReview.ts'
import { defaultVideoPrompt } from './skills.ts'
import { isGroup, videoContext } from './shotDesign.ts'
import { sharedScene } from './sceneContinuity.ts'
import { directionKey, type VideoDirection } from './videoDirector.ts'
import type { Asset, Project, Shot } from './types.ts'

export function frameDescription(p: Project, shot: Shot, instruction = '', kind: 'first' | 'key' = 'first') {
  return [
    beatPrompt(shot, kind === 'first' ? 'start' : 'move', instruction),
    p.ratio + ' 画幅，' + shot.seconds + ' 秒镜头，' + shot.scene,
    shot.videoPrompt?.trim() || defaultVideoPrompt(shot),
    stagingNotes(shot, instruction).frame,
    kind === 'key' &&
      shot.expectation &&
      '依据本镜预期，只画关键动作发生时的一个瞬间，不能拼入下一镜。' + shot.expectation,
    shot.characters.length ? '出镜人物为' + shot.characters.join('、') : '空镜，无人出镜',
    shot.dialogue.trim() && '可见对白仅参考情绪和口型，画外音与内心旁白不跟读，不绘制文字。' + shot.dialogue,
    instruction.trim(),
    p.style.name + '，' + p.style.prompt,
    p.memoryEnabled && p.memory,
  ]
    .filter(Boolean)
    .join('。')
}

export function frameReferenceHint(a: Asset, number: number) {
  const use =
    a.kind === 'character'
      ? isGroup(a)
        ? '只将清晰面部用于一位可见的前排成员，其余成员只统一服装与头饰，脸型、五官、年龄和神态各异'
        : '只用清楚的面部匹配此人的眉眼、鼻唇和下颌，保留发型与衣着，不把脸套给其他人'
      : a.kind === 'scene'
        ? '本地点的全景基准。按本镜机位取景，保持地标、出入口、通道和主光的相对位置，勿镜像或重排布景。局部镜头只画应入画的部分'
        : '参考道具外观'
  return '图' + number + '（' + [a.name, a.variant].filter(Boolean).join(' · ') + '）' + use + '。'
}

export function framePrompt(description: string, picked: Asset[]) {
  return [
    '绘制一幅电影剧情首帧，抓住动作已经开始的瞬间，按起始景别与机位构图，给后续动作留出空间。',
    ...picked.map((a, i) => frameReferenceHint(a, i + 1)),
    description,
    '所有出镜人物自然融入同一场景。群像遵守队形和人数，避免复制同一张脸。不要照搬角色设定图的姿势或背景，不要三视图、展示架、拼贴、字幕、文字或水印。',
  ].join('\n')
}

export function frameReferences(shot: Shot, designs: Asset[], shared = false) {
  const available = designs.filter((a) => a.image && !a.imageOutdated)
  const cast = available.filter((a) => a.kind === 'character')
  const order = shot.characters.map((name) => name.trim())
  cast.sort((a, b) => order.indexOf(a.name.trim()) - order.indexOf(b.name.trim()))
  const scene = available.find((a) => a.kind === 'scene')
  if (cast.length && scene && (shared || cast.some(isGroup) || /远景|全景|群像|队伍/.test(shot.camera))) {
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
  const keepScene = sharedScene(p, shot)
  const picked = frameReferences(shot, designs, keepScene)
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
              ? 'match the location and lighting. Use this master view to preserve the physical layout, pathways and fixed landmarks from the requested camera angle. Never mirror or rearrange the set.'
              : a.kind === 'character'
                ? isGroup(a)
                  ? 'match the face of one visible foreground member only. Share costume and headwear across the group, with distinct faces, ages and expressions. Preserve formation and scale.'
                  : 'use the clear face for this character alone. Preserve eyes, nose, mouth, jaw, hair and costume. Do not transfer their face to anyone else.'
                : 'preserve the appearance of this object.') +
            ' (' +
            a.name +
            ')',
        ),
        'Single full-bleed cinematic still inside the requested scene environment. No white-background character sheets, turnarounds, split-screens, collages, text or watermarks.',
      ].join('\n')
    : framePrompt(current?.frame ?? frameDescription(p, shot, instruction), picked)
  return {
    prompt,
    picked,
    keepScene,
    key: [
      picked.some((a) => a.kind === 'character') ? 'klein-v3-face/' + p.portrait : 'klein-v2',
      input,
      ...picked.map(imageKey),
      ...(directed ? [fingerprint(current.frame)] : []),
    ].join('/'),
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
  if (!['comfyui', 'customVideo'].includes(shotVideoAgent(p, shot).provider)) return false
  if (!shot.firstFrame) return true
  return shot.autoFrameKey !== undefined && shot.autoFrameKey !== autoFrameKey(p, shot, instruction)
}
