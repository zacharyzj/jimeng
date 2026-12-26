import { audioPromptContext, formatTimecode, shotAudioCueInfo } from './audioVideo.ts'
import { usesLocalVideo } from './media.ts'
import { episodeTargetSeconds, formatEpisodeMinutes } from './project.ts'
import { startAt } from './sound.ts'
import { simpleSceneRules } from './simpleScenes.ts'
import { defaultVideoPrompt } from './skills.ts'
import { tierRules, tierSuggestion } from './storyboardTier.ts'
import type { ProductionChange, ProductionTarget, Project, Shot } from './types.ts'

const shotFields = {
  camera: '景别与运镜',
  expectation: '预期效果与衔接',
  transition: '转场',
  beatCue: '踩点节奏',
  voiceDirection: '语气与重音',
  intonation: '音调',
  description: '画面与动作',
  scene: '场景',
  dialogue: '对白',
  seconds: '时长（秒）',
  characters: '角色',
}
type ShotField = keyof typeof shotFields

function durationLimit(p: Project) {
  return Math.min(p.shotLength, usesLocalVideo(p) ? 5 : 15)
}

function shotText(shot: Shot, field: ShotField | 'videoPrompt'): string {
  if (field === 'videoPrompt') return shot.videoPrompt?.trim() || defaultVideoPrompt(shot)
  if (field === 'characters') return shot.characters.join('、')
  return String(shot[field] ?? '')
}

function position(items: { id: string }[], id?: string) {
  if (id === undefined) return
  const index = items.findIndex((item) => item.id === id)
  if (index < 0) throw Error('所选对象已不存在，请重新选择。')
  return index + 1
}

// Positions in the prompt are always absolute, even when only one item is editable.
// Local IDs, media, attachment names and previous render data stay on this machine.
export function productionBrief(p: Project, t: ProductionTarget): string {
  const assets = p.assets.flatMap(({ kind, name, variant, description, episodes }, i) =>
    t.kind === 'assets' || !episodes.length || episodes.includes(t.episode)
      ? [{ asset: i + 1, kind, name, variant, description, episodes }]
      : [],
  )
  const rules =
    '序号从 1 开始，沿用资料中的编号。只提交用户要求修改的字段，给出新字段的完整值。不得增删、重排或生成媒体。仅咨询时 edits 为空数组。'
  if (t.kind === 'assets') {
    const selected = position(p.assets, t.asset)
    const related = selected && p.assets[selected - 1].episodes
    const outlines = p.episodes.flatMap(({ title, outline }, i) =>
      !related || !related.length || related.includes(i + 1) ? [{ episode: i + 1, title, outline }] : [],
    )
    return [
      '你是美术统筹，结合剧情、资产和不同造型，讨论并调整角色形象、场景或道具的画面描述。',
      selected ? '只允许修改资产 ' + selected + '。' : '可讨论全库已有资产。',
      rules,
      '格式 {"reply":"答复","edits":[{"asset":' + (selected ?? 1) + ',"description":"新描述"}]}',
      '资产资料 ' + JSON.stringify({ portrait: p.portrait, outlines, assets }),
    ].join('\n')
  }
  const episode = p.episodes[t.episode - 1]
  if (!episode) throw Error('未找到指定集。')
  const selected = position(episode.shots, t.shot)
  const video = t.kind === 'video'
  const example = '格式 {"reply":"答复","edits":[{"shot":' + (selected ?? 1)
  const shots = episode.shots.map((s, i) => {
    const start = startAt(episode.shots, i)
    const audioWindow = p.audioPlan ? shotAudioCueInfo(p.audioPlan, start, s.seconds) : undefined
    return {
      shot: i + 1,
      scene: s.scene,
      characters: s.characters,
      camera: s.camera,
      description: s.description,
      expectation: s.expectation,
      ...(s.transition ? { transition: s.transition } : {}),
      ...(s.beatCue ? { beatCue: s.beatCue } : {}),
      ...(audioWindow
        ? {
            audioWindow: `${formatTimecode(start)}–${formatTimecode(start + s.seconds)}`,
            audioHits: audioWindow.hits.map((h) => `+${h.offset}s`),
            ...(audioWindow.lyrics.length ? { lyrics: audioWindow.lyrics } : {}),
          }
        : {}),
      voiceDirection: s.voiceDirection,
      intonation: s.intonation,
      dialogue: s.dialogue,
      seconds: s.seconds,
      directorTier: video ? undefined : s.directorTier,
      tierReason: video ? undefined : s.tierReason,
      videoPrompt: video ? shotText(s, 'videoPrompt') : undefined,
      hasFirstFrame: !!s.firstFrame,
      hasVideo: !!s.video,
    }
  })
  const targetSeconds = p.audioPlan ? Math.round(p.audioPlan.duration) : episodeTargetSeconds(p.episodeMinutes)
  const currentSeconds = episode.shots.reduce((n, s) => n + s.seconds, 0)
  return [
    video
      ? '你是视频导演，结合前后镜头改进视频生成提示词。videoPrompt 替代原画面和运镜，须同时包含动作、构图和镜头运动。不改分镜。'
      : '你是分镜导演，结合本集剧本和前后镜头调整分镜。沿用角色和场景名称。时长为 3 到 ' +
        durationLimit(p) +
        ' 的整数秒，空镜人物为 []，无对白用空字符串。' +
        (p.audioPlan
          ? '本项目为音频驱动成片（总长约 ' +
            targetSeconds +
            ' 秒，约 ' +
            p.audioPlan.bpm +
            ' BPM），当前分镜合计 ' +
            currentSeconds +
            ' 秒，可一并调整 transition（转场）和 beatCue（踩点节奏）。'
          : targetSeconds
            ? '本集目标总时长约 ' +
              formatEpisodeMinutes(p.episodeMinutes) +
              '（约 ' +
              targetSeconds +
              ' 秒），当前合计 ' +
              currentSeconds +
              ' 秒。'
            : ''),
    '第 ' + t.episode + ' 集，' + (selected ? '只允许修改镜头 ' + selected + '。' : '可讨论本集全部镜头。'),
    ...simpleSceneRules(p, video ? 'video' : 'shotReview'),
    rules,
    ...(video ? [] : ['对提出实质修改的镜头，随修改附上调整后的导演建议。' + tierRules]),
    example +
      (video
        ? ',"videoPrompt":"新视频提示词"}]}'
        : ',"camera":"运镜","description":"画面和动作","expectation":"可检查的结果与切点","transition":"转场方式","beatCue":"镜内踩点节奏","voiceDirection":"语气、重音和停顿","intonation":"自然、上扬、下落、先扬后落、先降后扬之一","scene":"地点","characters":["姓名"],"dialogue":"对白","seconds":4,"directorTier":"standard","tierReason":"日常对话，以交代信息为主"}]}'),
    '本集资料 ' +
      JSON.stringify({
        title: episode.title,
        outline: episode.outline,
        body: episode.body,
        ...(targetSeconds ? { targetSeconds, currentSeconds } : {}),
        ...(p.audioPlan ? { audioPlan: audioPromptContext(p.audioPlan, durationLimit(p)) } : {}),
        assets,
        shots,
      }),
  ].join('\n')
}

function newText(value: unknown, allowEmpty = false) {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw Error('修改内容应为有效文本。')
  return value.trim()
}

function newShotText(p: Project, field: ShotField, value: unknown) {
  if (field === 'seconds') {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 3 || value > durationLimit(p))
      throw Error('单镜时长应为 3 到 ' + durationLimit(p) + ' 秒的整数。')
    return String(value)
  }
  if (field === 'characters') {
    if (!Array.isArray(value)) throw Error('角色应为姓名列表。')
    const names = value.map((name) => newText(name))
    if (names.some((name) => /[,，、\r\n]/.test(name))) throw Error('请将每个角色姓名单独列出。')
    return [...new Set(names)].join('、')
  }
  if (field === 'intonation' && !['', '自然', '上扬', '下落', '先扬后落', '先降后扬'].includes(String(value)))
    throw Error('请指定有效音调。')
  return newText(
    value,
    ['dialogue', 'expectation', 'transition', 'beatCue', 'voiceDirection', 'intonation'].includes(field),
  )
}

export function parseProductionEdits(p: Project, t: ProductionTarget, edits: unknown[]): ProductionChange[] {
  const changes: ProductionChange[] = []
  const seen = new Set<string>()
  const ordinal = t.kind === 'assets' ? 'asset' : 'shot'
  for (const item of edits) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('修改建议格式无效。')
    const row = item as Record<string, unknown>
    const n = row[ordinal]
    const suggestion = t.kind === 'shots' ? tierSuggestion(row) : undefined
    const fields = Object.keys(row).filter(
      (key) => key !== ordinal && !(t.kind === 'shots' && (key === 'directorTier' || key === 'tierReason')),
    )
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || !fields.length)
      throw Error('修改建议缺少有效编号或修改内容。')
    for (const field of fields) {
      const key = n + ':' + field
      if (seen.has(key)) throw Error('同一字段重复修改，请重新生成建议。')
      seen.add(key)
      const value = row[field]
      if (t.kind === 'assets') {
        const asset = p.assets[n - 1]
        if (!asset || (t.asset !== undefined && t.asset !== asset.id)) throw Error('资产超出所选范围。')
        if (field !== 'description') throw Error('只能修改资产描述。')
        changes.push({
          kind: 'assets',
          id: asset.id,
          field,
          label: [asset.name, asset.variant, '描述'].filter(Boolean).join(' · '),
          original: asset.description,
          value: newText(value),
        })
        continue
      }
      const shot = p.episodes[t.episode - 1]?.shots[n - 1]
      if (!shot || (t.shot !== undefined && t.shot !== shot.id)) throw Error('镜头超出所选范围。')
      const target = { episode: t.episode, id: shot.id }
      const label = '第 ' + t.episode + ' 集 · 镜头 ' + n + ' · '
      if (t.kind === 'video') {
        if (field !== 'videoPrompt') throw Error('只能修改视频提示词。')
        changes.push({
          ...target,
          kind: 'video',
          field,
          label: label + '视频提示词',
          original: shotText(shot, field),
          value: newText(value),
        })
      } else {
        if (!Object.hasOwn(shotFields, field)) throw Error('不支持修改此分镜字段。')
        const key = field as ShotField
        changes.push({
          ...target,
          kind: 'shots',
          field: key,
          ...(suggestion ? { tierSuggestion: suggestion } : {}),
          label: label + shotFields[key],
          original: shotText(shot, key),
          originalVideoPrompt: key === 'camera' || key === 'description' ? shot.videoPrompt : undefined,
          value: newShotText(p, key, value),
        })
      }
    }
  }
  return changes.filter((c) => c.original !== c.value)
}

export function productionConflict(p: Project, c: ProductionChange): boolean {
  if (c.kind === 'assets') return p.assets.find((a) => a.id === c.id)?.description !== c.original
  const shot = p.episodes[c.episode - 1]?.shots.find((s) => s.id === c.id)
  if (!shot || shotText(shot, c.field) !== c.original) return true
  // Another accepted storyboard field might already have reset the override.
  // Never clear a newer override that was not present when the suggestion arrived.
  if (c.field === 'camera' || c.field === 'description')
    return !!shot.videoPrompt && shot.videoPrompt !== c.originalVideoPrompt
  // The user can switch video services after the agent has replied.
  return c.field === 'seconds' && Number(c.value) > durationLimit(p)
}

export function applyProductionEdits(p: Project, edits: ProductionChange[]): Project {
  const assets = new Map<string, string>()
  const shots = new Map<string, Partial<Shot>>()
  for (const c of edits) {
    if (c.decision || productionConflict(p, c)) throw Error('建议已失效，请重新获取修改建议。')
    if (c.kind === 'assets') {
      assets.set(c.id, c.value)
      continue
    }
    const key = c.episode + ':' + c.id
    const patch = shots.get(key) ?? {}
    if (c.kind === 'shots' && c.tierSuggestion) {
      patch.directorTier = c.tierSuggestion.directorTier
      patch.tierReason = c.tierSuggestion.tierReason
    }
    if (c.field === 'seconds') patch.seconds = Number(c.value)
    else if (c.field === 'characters') patch.characters = c.value ? c.value.split('、') : []
    else patch[c.field] = c.value
    // A previous custom prompt would mask changes to these two storyboard fields.
    if (c.field === 'camera' || c.field === 'description') patch.videoPrompt = undefined
    shots.set(key, patch)
  }
  const next = { ...p }
  if (assets.size)
    next.assets = p.assets.map((a) => {
      const description = assets.get(a.id)
      return description === undefined ? a : { ...a, description, imageOutdated: !!a.image }
    })
  if (shots.size)
    next.episodes = p.episodes.map((e, i) => {
      const updated = e.shots.map((s) => {
        const patch = shots.get(i + 1 + ':' + s.id)
        return patch
          ? {
              ...s,
              ...patch,
              ...(s.cues && Object.keys(patch).some((k) => ['description', 'seconds', 'camera'].includes(k))
                ? { cues: undefined }
                : {}),
              ...(s.audit ? { audit: undefined } : {}),
              ...((s.storyFirst || s.keyFrame) &&
              Object.keys(patch).some(
                (k) => !['voiceDirection', 'intonation', 'directorTier', 'tierReason'].includes(k),
              )
                ? { framesOutdated: true }
                : {}),
              videoOutdated: !!(s.video || s.synced),
            }
          : s
      })
      return updated.some((s, j) => s !== e.shots[j]) ? { ...e, shots: updated } : e
    })
  return next
}
