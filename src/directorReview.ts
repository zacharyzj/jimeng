import { api, message } from './api.ts'
import { planAmbience } from './ambience.ts'
import { activeAmbience } from './shotAmbience.ts'
import { parseDialogue, type DialogueLine } from './voiceTurns.ts'
import { clipDuration } from './subtitles.ts'
import type { Episode, Project, Provider, Shot } from './types.ts'

export const categories = {
  expression: '脸部与表情',
  speech: '口语与节奏',
  lips: '口型与站位',
  sound: '背景音与配乐',
  continuity: '动作与连续性',
}
export type Audit = {
  provider: Provider
  findings: Record<keyof typeof categories, string>
  issues: string[]
  limitation?: string
}

function brief(s: Shot, index: number) {
  const { scene, camera, characters, dialogue, description, seconds } = s
  return { number: index + 1, scene, camera, characters, dialogue, description, seconds }
}

export async function attributeLines(p: Project, s: Shot, lines: DialogueLine[], signal: AbortSignal) {
  const missing = lines.flatMap((line, i) => (!line.name && !line.offscreen ? [i + 1] : []))
  if (!missing.length) return lines
  const assigned = new Map<number, string>()
  const provider = p.agents.director
  if (provider !== 'demo' && s.characters.length) {
    const prompt = [
      '按本镜动作、称呼和上下句为未署名的台词判断说话人。只选出镜角色原名，证据不足就省略该句，不许按出场顺序猜测。只返回 JSON {"speakers":[{"line":1,"name":"角色原名"}]}，句号从 1 开始。',
      JSON.stringify({
        description: s.description,
        characters: s.characters,
        missing,
        lines: lines.map(({ name, text, offscreen }, i) => ({ line: i + 1, name, text, offscreen })),
      }),
    ].join('\n')
    const raw = await api(
      'text',
      { provider, ...p.agentOptions?.director, prompt, refs: [], directorReview: true },
      signal,
    )
    signal.throwIfAborted()
    const rows = JSON.parse(raw)?.speakers
    if (!Array.isArray(rows)) throw Error('导演未返回台词归属，已保留现有配音。')
    for (const r of rows) {
      if (missing.includes(r?.line) && s.characters.includes(r.name))
        assigned.set(r.line, assigned.has(r.line) ? '' : r.name)
    }
  }
  return lines.map((l, i) =>
    missing.includes(i + 1)
      ? { ...l, name: assigned.get(i + 1) || '画外音', offscreen: !assigned.get(i + 1) }
      : l,
  )
}

export function localReview(episode: Episode, index: number): Audit {
  const s = episode.shots[index]
  const lines = parseDialogue(s.dialogue, s.characters)
  const spoken = lines.filter((t) => !t.offscreen)
  const issues: string[] = []
  const seconds =
    lines.reduce(
      (sum, { text }) =>
        sum + (text.match(/[\u3400-\u9fff]/g)?.length ?? 0) / 4 + (text.match(/[a-z]+/gi)?.length ?? 0) / 2.5,
      0,
    ) +
    Math.max(0, lines.length - 1) * 0.12
  if (seconds > s.seconds + 0.15) issues.push('按常用语速估计对白偏长，建议缩短或拆镜。')
  if (spoken.some((l) => !l.name)) issues.push('对白缺少说话人标记。')
  if (
    s.characters.length > 1 &&
    spoken.length &&
    !/画[面]?[左右中]|左侧|右侧|居中|左边|右边|left|right/i.test(s.description)
  )
    issues.push('多人同框缺少首帧站位，可能无法匹配说话人。')
  const ambience = planAmbience(episode, index)
  return {
    provider: 'demo',
    issues,
    findings: {
      expression: s.characters.length
        ? /笑|皱|神情|表情|眼神|眨|望|抬眼|低头|哭|凝视/.test(s.description)
          ? '已描述表情或视线，待核对实际画面。'
          : '缺少明确表情或视线提示，远景可忽略。'
        : '空镜，无角色表情要求。',
      speech: lines.length
        ? lines.length + ' 句，粗估 ' + seconds.toFixed(1) + ' 秒 / 镜长 ' + s.seconds + ' 秒。自然度待核验。'
        : '无台词。',
      lips: spoken.length
        ? '画内对白 ' +
          spoken.length +
          ' 段，画外 ' +
          (lines.length - spoken.length) +
          ' 段。待核对可见嘴部。'
        : '无需驱动口型。',
      sound: '预计环境音 · ' + (ambience.labels.join('、') || '安静') + '。成片混音待核验。',
      continuity: '待核对动作衔接、道具接触与光影变化。',
    },
  }
}

export function parseAudit(raw: unknown, provider: Provider): Audit {
  if (!raw || typeof raw !== 'object') throw Error('缺少审查记录。')
  const record = raw as Record<string, unknown>
  const findings = {} as Audit['findings']
  for (const key of Object.keys(categories) as (keyof typeof categories)[]) {
    const value = record[key]
    if (typeof value !== 'string' || !value.trim() || value.length > 500)
      throw Error('导演未完整覆盖五项检查。')
    findings[key] = value.trim()
  }
  const issues = record.issues
  if (
    !Array.isArray(issues) ||
    issues.length > 12 ||
    !issues.every((s) => typeof s === 'string' && s.trim() && s.length <= 500)
  )
    throw Error('导演审查疑点无效。')
  return { provider, findings, issues }
}

const schema =
  '{"number":1,"expression":"表情与视线","speech":"口语自然度与时长","lips":"说话人、口型与听众","sound":"环境音、动作声与配乐","continuity":"动作、光影和道具","issues":["具体风险和最小返工建议"]}'
export async function auditStoryboard(
  p: Project,
  episode: Episode,
  signal: AbortSignal,
  publish?: (shots: Shot[], done: number) => void,
) {
  const provider = p.agents.director
  const shots = episode.shots.map((s, i) => ({ ...s, audit: localReview(episode, i) }))
  if (provider === 'demo') return shots
  publish?.([...shots], 0)
  for (let start = 0; start < shots.length; start += 8) {
    signal.throwIfAborted()
    const slice = shots.slice(start, start + 8)
    const input = slice.map((s, i) => ({
      ...brief(s, start + i),
      soundPlan: planAmbience(episode, start + i).labels,
    }))
    const prompt = [
      '执行分镜完成审查。以下只有文字，按原镜号逐镜审查。明确哪些仍需成片验证。每个字段写一句具体短评，疑点为零用空数组。禁止改写镜头。',
      '只返回 JSON {"reviews":[' + schema + ']}，每个镜号恰好一次。',
      JSON.stringify({ style: p.style.name, shots: input }),
    ].join('\n')
    let rows: Record<string, unknown>[] = []
    let failure = ''
    try {
      const raw = await api(
        'text',
        { ...p.agentOptions?.director, provider, prompt, refs: [], directorReview: true },
        signal,
      )
      const reviews = JSON.parse(raw)?.reviews
      if (!Array.isArray(reviews)) throw Error('未收到分镜审查列表。')
      rows = reviews.filter((r) => r && typeof r === 'object')
    } catch (e) {
      signal.throwIfAborted()
      failure = message(e)
    }
    signal.throwIfAborted()
    for (const [i, s] of slice.entries()) {
      const number = start + i + 1
      const matches = rows.filter((row) => row.number === number)
      try {
        if (matches.length !== 1) throw Error(failure || '镜号缺失或重复。')
        shots[number - 1] = { ...s, audit: parseAudit(matches[0], provider) }
      } catch (e) {
        shots[number - 1] = {
          ...s,
          audit: { ...s.audit, limitation: '导演审查未完成，保留本机预检。' + message(e) },
        }
      }
    }
    publish?.([...shots], start + slice.length)
  }
  return shots
}

// Decode only the generated tracks. Never send a recording or voice reference
// to the director. Levels are pre-mix estimates, not a pronunciation score.
export async function trackLevel(audio: Blob, gain: number, seconds: number, start = 0, loop = false) {
  try {
    const context = new OfflineAudioContext(1, 1, 24000)
    const decoded = await context.decodeAudioData(await audio.arrayBuffer())
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
    const n = Math.min(Math.round(seconds * decoded.sampleRate), loop ? Infinity : decoded.length)
    let peak = 0,
      power = 0
    for (const channel of channels) {
      for (let i = 0; i < n; i++) {
        const sample = channel[(Math.round(start * decoded.sampleRate) + i) % channel.length] * gain
        peak = Math.max(peak, Math.abs(sample))
        power += sample * sample
      }
    }
    return {
      seconds: +decoded.duration.toFixed(3),
      peak: +peak.toFixed(3),
      rmsDb: Math.round(10 * Math.log10(Math.max(1e-12, power / Math.max(1, n * channels.length)))),
    }
  } catch {
    return undefined
  }
}

export async function soundEvidence(episode: Episode, index: number) {
  const s = episode.shots[index]
  const duration = clipDuration(s)
  const ambience = activeAmbience(episode, index)
  const music = episode.music
  const start = episode.shots.slice(0, index).reduce((n, shot) => n + shot.seconds, 0)
  const [speech, bg, bgm] = await Promise.all([
    s.dubbing && trackLevel(s.dubbing.audio, 1, duration),
    ambience && trackLevel(ambience.audio, ambience.volume, duration),
    music && trackLevel(music.audio, music.volume, duration, start, true),
  ])
  const issues: string[] = []
  if (s.dubbing && !speech) issues.push('无法读取配音电平。')
  if (speech) {
    if (speech.seconds > duration + 0.05) issues.push('配音尾部超出镜头。')
    if (speech.peak < 0.001) issues.push('配音近乎静音。')
    if (speech.peak >= 0.999) issues.push('配音峰值接近满幅。')
    if ([bg, bgm].some((t) => t && t.rmsDb > -80 && t.rmsDb >= speech.rmsDb - 6))
      issues.push('背景音电平接近或超过人声，存在遮蔽风险。')
  }
  if (s.ambience && !ambience) issues.push('环境音已过期，导出将忽略。')
  return { speech, bg, bgm, ambience: ambience?.labels, issues }
}

export async function auditSync(
  p: Project,
  episode: Episode,
  index: number,
  sheet: string | undefined,
  signal: AbortSignal,
): Promise<Audit> {
  const s = episode.shots[index]
  const provider = p.agents.director
  const audio = await soundEvidence(episode, index)
  signal.throwIfAborted()
  const timing = s.dubbing?.dialogue?.turns.map(({ name, start, end, text, offscreen }) => ({
    name,
    start,
    end,
    text,
    offscreen,
  }))
  const sync = s.lipSync
  const local = localReview(episode, index)
  const base: Audit = {
    provider: 'demo',
    issues: audio.issues,
    findings: {
      ...local.findings,
      expression: '实际表情和嘴周细节待看图核验。',
      lips:
        '已生成口型。' +
        (sync?.segments
          ? sync.segments.length + ' 段，跳过 ' + (sync.casting?.skipped.join('、') || '无') + '。'
          : '单人同步。') +
        '逐音素同步待核验。',
      speech: audio.speech
        ? '配音 ' + audio.speech.seconds + ' 秒，电平 ' + audio.speech.rmsDb + ' dBFS，未听审发音。'
        : '配音数据待核验。',
      sound:
        (audio.bg ? '环境音 ' + audio.bg.rmsDb + ' dBFS' : '暂无可测环境音') +
        (audio.bgm ? '，配乐 ' + audio.bgm.rmsDb + ' dBFS' : '，暂无可测配乐'),
    },
  }
  if (provider === 'demo') return base
  const refs = sheet ? [{ name: '同步后抽帧', type: 'image', data: sheet }] : []
  const prompt = [
    '执行成片与后期审查。' +
      (sheet ? '联图按先横后纵排序，格下标秒数。' : '未提供抽帧，请勿声称看过画面。') +
      '只提供台词、轨道时长和电平等数据，没有音频。只评估可验证项目。返回单个严格 JSON 对象 ' +
      schema,
    JSON.stringify({
      ...brief(s, index),
      text: s.dubbing?.text,
      timing,
      audio,
      offsetMs: sync?.offsetMs,
      window: [sync?.start, sync?.end],
      segments: sync?.segments?.map(({ name, start, end, mouth }) => ({
        name,
        start,
        end,
        x: mouth.x,
        y: mouth.y,
      })),
      skipped: sync?.casting?.skipped,
    }),
  ].join('\n')
  try {
    const raw = await api(
      'text',
      { ...p.agentOptions?.director, provider, prompt, refs, directorReview: true },
      signal,
    )
    signal.throwIfAborted()
    const row = JSON.parse(raw)
    if (row?.number !== index + 1) throw Error('审查镜号错误。')
    const audit = parseAudit(row, provider)
    return { ...audit, issues: [...new Set([...audio.issues, ...audit.issues])] }
  } catch (e) {
    signal.throwIfAborted()
    return { ...base, limitation: '导演复核失败，保留本机结果。' + message(e) }
  }
}
