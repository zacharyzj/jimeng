import { actionBeats } from './actionBeats.ts'
import type { Shot, ShotTier } from './types.ts'

export const tierRules =
  '逐镜判断制作档位。directorTier 只能填 standard（常规）或 premium（精品）。优先把精品留给需要看清细微情绪的大特写、群像中需要辨认的小脸、受力与接触复杂的关键动作、揭晓或反转等叙事高潮。普通交代、过场和日常对话用常规。结合本镜的具体任务独立判断，不设固定比例。tierReason 用一句不超过 30 字的中文说明本镜依据。不要指定模型、渲染参数或手动档位。'

type Recommendation = { directorTier: ShotTier; tierReason: string }

export function tierSuggestion(row: Record<string, unknown>): Recommendation | undefined {
  const { directorTier, tierReason } = row
  if (directorTier !== 'standard' && directorTier !== 'premium') return
  const reason = typeof tierReason === 'string' ? tierReason.replace(/\s+/g, ' ').trim() : ''
  return {
    directorTier,
    tierReason:
      [...reason].slice(0, 30).join('') ||
      (directorTier === 'premium' ? '导演建议优先保留本镜细节。' : '导演判断常规画质可满足本镜需要。'),
  }
}

// Only newly generated storyboards use this estimate. Never reclassify a
// saved project, a finished cut, or a shot just because its editor opened.
function estimate(shot: Shot): Recommendation {
  const text = [shot.camera, shot.description, shot.expectation].join(' ')
  const premium = (tierReason: string): Recommendation => ({ directorTier: 'premium', tierReason })
  if (/揭晓|真相大白|身份曝光|反转|高潮|决战|生死抉择|climax|revelation/i.test(text))
    return premium('剧情转折，需要看清关键线索与反应。')
  if (
    /群像|群戏|人群|队列|仪仗|群臣|众人|多人同框|小脸|crowd/i.test(text) ||
    (shot.characters.length >= 3 && /全景|远景|大景别|广角|wide shot/i.test(text))
  )
    return premium('多人同框，需要分辨小脸和人物位置。')
  if (
    /特写|近景|close[- ]?up/i.test(text) &&
    /眼神|眼眶|瞳孔|泪|嘴角|微表情|颤抖|惊恐|愤怒|哽咽|震惊|tears?|trembl/i.test(text)
  )
    return premium('近距离表演需要保留细微表情。')
  if (
    shot.cues?.some((c) => ['impact', 'snap', 'gallop'].includes(c.kind)) ||
    actionBeats(shot).some(({ kind }) => !['thought', 'shortCall'].includes(kind)) ||
    /搏斗|打斗|追逐|追车|飞跃|坠落|碰撞|爆炸|冲撞|摔落|抬轿|chase|collision/i.test(text)
  )
    return premium('关键动作需要看清受力、位移和接触。')
  return {
    directorTier: 'standard',
    tierReason: shot.dialogue ? '以常规对白和反应为主。' : '以交代环境或日常动作为主。',
  }
}

// A fresh breakdown gets new IDs. Carry a manual choice only when the
// underlying beat can be identified, not just by its old list position.
function identity(s: Shot) {
  return JSON.stringify([s.scene, s.characters, s.description, s.dialogue])
}

export function classifyStoryboard(shots: Shot[], previous: Shot[] = [], rows?: Record<string, unknown>[]) {
  const choices = new Map<string, ShotTier | undefined>()
  for (const s of previous) {
    const key = identity(s)
    choices.set(key, choices.has(key) ? undefined : s.tierOverride)
  }
  const keys = shots.map(identity)
  const unique = new Set<string>()
  for (const key of keys) {
    if (unique.has(key)) choices.delete(key)
    unique.add(key)
  }
  return shots.map((shot, i) => {
    const before = previous[i]
    const sameSlot = previous.length === shots.length && identity(before) === keys[i]
    const tierOverride = sameSlot ? before.tierOverride : choices.get(keys[i])
    const suggestion = rows && tierSuggestion(rows[i])
    return {
      ...shot,
      ...(suggestion ?? estimate(shot)),
      ...(tierOverride ? { tierOverride } : {}),
    }
  })
}
