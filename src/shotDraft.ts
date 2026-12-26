import type { Shot } from './types.ts'

const fields = {
  scene: '场景',
  characters: '角色',
  camera: '景别与运镜',
  seconds: '时长',
  description: '画面与动作',
  dialogue: '对白',
  expectation: '预期效果与衔接',
  transition: '转场设计',
  beatCue: '踩点节奏',
  voiceDirection: '语气、重音与停顿',
  intonation: '音调',
}

// The form can stay open while an Agent finishes a take. Apply only the edited
// fields to the latest shot, never the media or settings captured at form open.
export function applyShotDraft(base: Shot, draft: Shot, current: Shot): Shot {
  if (base.id !== current.id || draft.id !== base.id) throw Error('镜头已变更，请重新打开。')
  const next = { ...current }
  const changed = new Set<keyof typeof fields>()
  function merge<K extends keyof typeof fields>(key: K) {
    const value = (s: Shot) => (key === 'characters' ? s.characters.join('、') : s[key])
    if (value(base) === value(draft) || value(current) === value(draft)) return
    if (value(base) !== value(current))
      throw Error(
        '「' + fields[key] + '」已被更新为「' + (value(current) ?? '') + '」。请核对，草稿尚未保存。',
      )
    next[key] = draft[key]
    changed.add(key)
  }
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) merge(key)
  if (!changed.size) return current
  next.audit = undefined
  next.draftDirection = undefined
  next.videoOutdated = !!(current.video || current.synced)
  const core = ['scene', 'characters', 'camera', 'seconds', 'description', 'dialogue'] as const
  if (!core.some((key) => changed.has(key))) {
    next.quality = undefined
    if (changed.has('expectation') && current.keyFrame) next.framesOutdated = true
    return next
  }
  next.framesOutdated = !!(current.storyFirst || current.keyFrame)
  if (changed.has('camera') || changed.has('description')) next.videoPrompt = undefined
  if (current.video || current.dubbing || current.pendingRun || current.synced) {
    next.cues = current.cues?.filter((a) => a.source === 'plan' && a.start < next.seconds)
  } else {
    next.videoSource = undefined
    next.videoOutdated = undefined
    next.direction = undefined
    next.quality = undefined
    next.timing = undefined
    next.lipSync = undefined
    next.mouth = undefined
    next.processed = undefined
  }
  return next
}
