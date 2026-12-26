import { naturalGaze, clearPath, carriesSedan } from './physicalContinuity.ts'
import { api, message } from './api.ts'
import { planAmbience } from './ambience.ts'
import { activeAmbience } from './shotAmbience.ts'
import { parseDialogue, type DialogueLine } from './voiceTurns.ts'
import { clipDuration } from './subtitles.ts'
import { beatPrompt } from './actionBeats.ts'
import { shotTimeline } from './shotTimeline.ts'
import { sceneVisits } from './sceneContinuity.ts'
import { startAt } from './sound.ts'
import { pitchEvidence, validDelivery, type Delivery } from './performance.ts'
import type { Episode, Project, Provider, Shot } from './types.ts'

export const categories = {
  expression: '脸部与表情',
  speech: '口语与节奏',
  lips: '口型与站位',
  sound: '背景音与配乐',
  continuity: '空间与动作连续性',
}
export type Audit = {
  rejectTiming?: boolean
  delivery?: Delivery
  provider: Provider
  findings: Record<keyof typeof categories, string>
  issues: string[]
  limitation?: string
}

// Use the same shot-specific staging in the storyboard, first-frame and motion
// prompts. Never derive a visible prop or action from dialogue or asset names.
export function stagingNotes(s: Shot, instruction = '') {
  const action = s.videoPrompt?.trim() || [s.description, s.camera].join(' ')
  const text = [action, instruction]
    .join(' ')
    .replace(/(?:不要|不再|避免|禁止|切勿)(?:再)?(?:眯眼|闭眼|松手|接过|握住|抓住|抬轿)/g, '')
  const frame: string[] = []
  const motion: string[] = []
  const continuity: string[] = []
  let expression = ''
  if (!s.characters.length || /空镜|无人出镜|无人入镜|无人物|画面无人|empty shot|no people/i.test(text))
    return { frame: '', motion: '', expression, continuity: '' }

  const detail = /只拍(?:手|脚|鞋|道具|局部)|(?:手部?|手指|脚步?|足部|道具|局部|肩部)特写|hands? only/i.test(
    text,
  )
  const hidden =
    detail || /背影|背对镜头|剪影|蒙面|不露脸|面具遮|大远景|silhouette|back to camera/i.test(text)
  const eyes = naturalGaze(text)
  if (!hidden) {
    if (eyes) frame.push('可见的眼睛自然睁开，视线落在本镜目标上。')
    motion.push('同一角色面部的眼距、鼻形和下颌比例稳定，遮挡前后身份一致。')
    if (eyes) motion.push('如有自然眨眼，短暂合拢后即恢复原眼神。')
    expression =
      '按站位追踪同一角色，核对五官是否漂移。' +
      (eyes ? '区分自然眨眼和持续异常眯眼。' : '保留原定眼部表演。')
  }
  const foreground = !clearPath(text)
  if (!detail && !foreground && !/特写|close.up/i.test(text)) {
    frame.push('留出主体前方的动作空间，画幅下缘和两侧不插入额外的半截人物。')
    motion.push('按既定走位保持前后层次，主体的动作路线始终清楚。')
    continuity.push('核对人物走位和出入画路径，防止额外的半截人物闯入前景。')
  }
  const sedan = carriesSedan(text)
  const carrying = sedan || /肩扛|扛(?:起|着)|肩挑|负重|bearers|carrying|gripping the shafts/i.test(text)
  const transfer =
    /递给|递过|接过|交接|转交|松手|放下(?!心|戒备|警惕)|脱手|放开|hand(?:s|ing)? over|let go|release[sd]?\b/i.test(
      text,
    )
  const holding =
    /手持(?!镜头|摄影|拍摄|跟拍|运镜|相机)|手握|持[刀剑枪伞灯]|握(?:紧|住|着)|攥|抓(?:住|紧|着)|紧握|提着|举着|捧着|托(?:着|住)|拉住|握柄|\b(?:grip|hold)(?:s|ping|ing)?\b/i.test(
      text,
    )
  const touch = /触碰|伸手(?:摸|碰|推)|手扶|推开|按住|抵住|敲击|挥锤|击打|拉开(?:门|窗)/.test(text)
  if (carrying || holding || transfer || touch) {
    if (sedan) frame.unshift('承重时轿杠连着轿身，肩或手托实杠身，轿底离地。')
    else if (carrying) frame.unshift('明确负重部位贴合的支点和受力方向。')
    else frame.unshift('按当前动作阶段交代手或工具与物件的接触位置或分离间隙。')
    if (carrying) motion.unshift('承重时重心稳在支撑侧，负重随身体起伏，支点不滑移。')
    if (transfer) motion.push('按动作顺序交代原支点、承接或落点及松手时刻。')
    else if (holding) motion.push('握持时手指贴合握处，手和物件同步移动，保持相对位置。')
    if (touch) motion.push('触及物件后才沿施力方向产生相应反馈。')
    continuity.push('核对接触点与受力方向，排查悬空、穿透和意外滑脱。')
    if (transfer) continuity.push('按交接或释放时刻核对支撑变化。')
  }
  return {
    frame: frame.join('').replace(/。$/, ''),
    motion: motion.join('').replace(/。$/, ''),
    expression,
    continuity: continuity.join(''),
  }
}

function brief(s: Shot, index: number) {
  const { scene, camera, characters, dialogue, description, seconds } = s
  return {
    number: index + 1,
    scene,
    camera,
    characters,
    dialogue,
    description,
    expectation: s.expectation,
    voiceDirection: s.voiceDirection,
    intonation: s.intonation,
    seconds,
    checkpoints: beatPrompt(s, 'check') || undefined,
  }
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
  const duration = clipDuration(s)
  if (!s.dubbing && seconds > duration + 0.15) issues.push('按常用语速估计对白偏长，建议缩短或拆镜。')
  if (spoken.some((l) => !l.name)) issues.push('对白缺少说话人标记。')
  if (
    s.characters.length > 1 &&
    spoken.length &&
    !/画[面]?[左右中]|左侧|右侧|居中|左边|右边|left|right/i.test(s.description)
  )
    issues.push('多人同框缺少首帧站位，可能无法匹配说话人。')
  const ambience = planAmbience(episode, index)
  const staging = stagingNotes(s)
  return {
    provider: 'demo',
    issues,
    findings: {
      expression: staging.expression
        ? (/笑|皱|神情|表情|眼神|眨|望|抬眼|低头|哭|凝视/.test(s.description)
            ? '已描述表情或视线。'
            : '缺少明确表情或视线提示，远景可忽略。') +
          '待看成片，' +
          staging.expression
        : '本镜不要求正面表情。',
      speech: lines.length
        ? lines.length +
          ' 句，粗估 ' +
          seconds.toFixed(1) +
          ' 秒 / 镜长 ' +
          +duration.toFixed(2) +
          ' 秒。自然度待核验。'
        : '无台词。',
      lips: spoken.length
        ? '画内对白 ' +
          spoken.length +
          ' 段，画外 ' +
          (lines.length - spoken.length) +
          ' 段。待核对可见嘴部。'
        : '无需驱动口型。',
      sound: '预计环境音 · ' + (ambience.labels.join('、') || '安静') + '。成片混音待核验。',
      continuity:
        (beatPrompt(s, 'check') + staging.continuity || '待核对动作衔接与光影变化。') +
        (s.scene.trim() && episode.shots.some((other) => other.id !== s.id && other.scene.trim() === s.scene.trim())
          ? '对照同场全景核验地标、轴线、出入画和道具状态。'
          : ''),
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
  return {
    provider,
    findings,
    issues,
    ...(validDelivery(record.delivery) ? { delivery: record.delivery } : {}),
  }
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
  const visits = sceneVisits(p, episode)
  const shots = episode.shots.map((s, i) => ({ ...s, audit: localReview(episode, i) }))
  if (provider === 'demo') return shots
  publish?.([...shots], 0)
  for (let start = 0; start < shots.length; start += 8) {
    signal.throwIfAborted()
    const slice = shots.slice(start, start + 8)
    const input = slice.map((s, i) => {
      const { expression, continuity } = stagingNotes(s)
      return {
        ...brief(s, start + i),
        scenePlan: visits[start + i].plan,
        staging: expression || continuity ? { expression, continuity } : undefined,
        soundPlan: planAmbience(episode, start + i).labels,
      }
    })
    const prompt = [
      '执行分镜完成审查。以下只有文字，按原镜号逐镜审查。明确哪些仍需成片验证。每个字段写一句具体短评，疑点为零用空数组。禁止改写镜头。',
      '有 scenePlan 时，在 continuity 对照全景布局 layout、同场首镜 first 与上次同场镜 previous 的镜尾计划 previousEnd，检查机位、地标、轴线、进出路线与道具状态。reference 只标记图片是否存在，不能据此声称看过全景。缺图或过期注明待补。反打按机位推算，不按画面左右机械判错。',
      '按各镜 staging 检查表情与动作设计是否可拍，在对应字段给出待验证的具体时刻和部位。尊重原定景别、遮挡和表演，不能将待检项直接写成已发生的画面缺陷。',
      '按 expectation 核对动作结果、拟音和镜尾接续，按 voiceDirection 与 intonation 核对重音、停顿和音调起伏。没有音高或人声证据时标注待听检，不能用台词推断录音。每条有对白时在记录增加 delivery，按动作与台词选 neutral、startled（先惊后急）、urgent、excited、tender、questioning、angry 之一。在 speech 说明语气转折、重读与收尾。表演提示不能写入台词。',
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

// Approximate voiced bounds in a clean, isolated dub. Do not infer phonemes
// or mouth alignment from amplitude, or treat a music bed as speech.
export function voiceBounds(power: Float64Array, frameSeconds: number, duration: number) {
  let max = 0
  for (const p of power) max = Math.max(max, p)
  // -48 dBFS absolute floor or -32 dB relative to the loudest window.
  const floor = Math.max(10 ** -4.8, max * 10 ** -3.2)
  let start = -1,
    end = -1
  for (let i = 1; i < power.length; i++) {
    if (power[i - 1] < floor || power[i] < floor) continue
    if (start === -1) start = i - 1
    end = i + 1
  }
  return start === -1
    ? undefined
    : { start: +(start * frameSeconds).toFixed(3), end: +Math.min(duration, end * frameSeconds).toFixed(3) }
}

// Keep audible pauses, not individual syllables. 120 ms is slightly less
// than two frames of A14B output. Do not imply phoneme precision.
export function speechWindows(power: Float64Array, step: number, seconds: number) {
  let max = 0
  for (const value of power) max = Math.max(max, value)
  const floor = Math.max(10 ** -4.8, max * 10 ** -2.8)
  const windows: { start: number; end: number }[] = []
  for (let i = 1; i < power.length; i++) {
    if (power[i] < floor || power[i - 1] < floor) continue
    const start = (i - 1) * step,
      end = Math.min((i + 1) * step, seconds)
    const last = windows.at(-1)
    if (last && start - last.end < 0.12) last.end = end
    else windows.push({ start, end })
  }
  return windows
    .filter((t) => t.end - t.start >= 0.06)
    .map((t) => ({ start: +t.start.toFixed(2), end: +t.end.toFixed(2) }))
}

// Decode only the generated tracks. Never send a recording or voice reference
// to the director. Levels are pre-mix estimates, not a pronunciation score.
export async function trackLevel(
  audio: Blob,
  gain: number,
  seconds: number,
  start = 0,
  loop = false,
  speech = false,
) {
  try {
    const context = new OfflineAudioContext(1, 1, 24000)
    const decoded = await context.decodeAudioData(await audio.arrayBuffer())
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
    const n = Math.min(Math.round(seconds * decoded.sampleRate), loop ? Infinity : decoded.length)
    const size = Math.max(1, Math.round(decoded.sampleRate * 0.01))
    const bins = speech ? new Float64Array(Math.ceil(n / size)) : undefined
    let peak = 0,
      power = 0
    for (const channel of channels) {
      for (let i = 0; i < n; i++) {
        const sample = channel[(Math.round(start * decoded.sampleRate) + i) % channel.length] * gain
        peak = Math.max(peak, Math.abs(sample))
        power += sample * sample
        if (bins) bins[Math.floor(i / size)] += (sample * sample) / (size * channels.length)
      }
    }
    return {
      seconds: +decoded.duration.toFixed(3),
      active: bins && voiceBounds(bins, size / decoded.sampleRate, n / decoded.sampleRate),
      pitchHz: speech
        ? pitchEvidence(
            channels.length === 1
              ? channels[0].subarray(0, n)
              : Float32Array.from(
                  { length: n },
                  (_, i) => channels.reduce((sum, ch) => sum + ch[i], 0) / channels.length,
                ),
            decoded.sampleRate,
          )
        : undefined,
      phrases: bins && speechWindows(bins, size / decoded.sampleRate, n / decoded.sampleRate),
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
  const start = startAt(episode.shots, index)
  const [speech, bg, bgm] = await Promise.all([
    s.dubbing && trackLevel(s.dubbing.audio, 1, duration, 0, false, true),
    ambience && trackLevel(ambience.audio, ambience.volume, duration),
    music && trackLevel(music.audio, music.volume, duration, start, true),
  ])
  const issues: string[] = []
  const prev = episode.shots[index - 1]
  const tail = prev && activeAmbience(episode, index - 1)
  const prior = tail && (await trackLevel(tail.audio, tail.volume, clipDuration(prev)))
  const sameSet = prev && s.scene === prev.scene
  const sameSpeaker =
    prev?.dubbing &&
    s.dubbing &&
    s.characters.length === 1 &&
    prev.characters.length === 1 &&
    s.characters[0] === prev.characters[0] &&
    !prev.dubbing.narration &&
    !s.dubbing.narration
  const continuity = {
    sameSet: !!sameSet,
    sameSpeaker: !!sameSpeaker,
    voiceChanged: sameSpeaker
      ? (prev.dubbing?.voiceVersion ?? prev.dubbing?.voice) !== (s.dubbing?.voiceVersion ?? s.dubbing?.voice)
      : undefined,
    backgroundDeltaDb: prior && bg ? bg.rmsDb - prior.rmsDb : undefined,
  }
  if (sameSet && Math.abs(continuity.backgroundDeltaDb ?? 0) > 9)
    issues.push('同场环境轨平均电平变化超过 9 dB，请听检切点。')
  if (continuity.voiceChanged) issues.push('相邻镜同角色的配音音色版本有变化，请核对。')
  if (s.dubbing && !speech) issues.push('无法读取配音电平。')
  if (speech) {
    if (!speech.active) issues.push('配音轨未检测到连续发声，请检查是否静音。')
    if (speech.seconds > duration + 0.05) issues.push('配音尾部超出镜头。')
    if (speech.peak < 0.001) issues.push('配音近乎静音。')
    if (speech.peak >= 0.999) issues.push('配音峰值接近满幅。')
    if ([bg, bgm].some((t) => t && t.rmsDb > -80 && t.rmsDb >= speech.rmsDb - 6))
      issues.push('背景音电平接近或超过人声，存在遮蔽风险。')
  }
  if (s.ambience && !ambience) issues.push('环境音已过期，导出将忽略。')
  return { speech, bg, bgm, ambience: ambience?.labels, issues, continuity }
}

export async function auditSync(
  p: Project,
  episode: Episode,
  index: number,
  sheet: string | undefined,
  signal: AbortSignal,
  tracking?: { samples: number; receive: (value: unknown) => void },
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
        (sync ? '已生成口型。' : '已有画面和独立配音。') +
        (sync?.segments
          ? sync.segments.length + ' 段，跳过 ' + (sync.casting?.skipped.join('、') || '无') + '。'
          : '') +
        '逐音素同步待核验。',
      speech: audio.speech
        ? '配音 ' +
          audio.speech.seconds +
          ' 秒，电平 ' +
          audio.speech.rmsDb +
          ' dBFS。' +
          (audio.speech.pitchHz
            ? '有声段前中后基频约 ' + audio.speech.pitchHz.join(' → ') + ' Hz。'
            : '基频样本不足。') +
          '发音待听审。'
        : '配音数据待核验。',
      sound:
        (audio.bg ? '环境音 ' + audio.bg.rmsDb + ' dBFS' : '暂无可测环境音') +
        (audio.bgm ? '，配乐 ' + audio.bgm.rmsDb + ' dBFS' : '，暂无可测配乐'),
    },
  }
  if (provider === 'demo') return base
  const refs = sheet ? [{ name: '本镜抽帧', type: 'image', data: sheet }] : []
  const prompt = [
    '执行成片与后期审查。' +
      (sheet ? '联图按先横后纵排序，格下标秒数。' : '未提供抽帧，请勿声称看过画面。') +
      '对照配音轨的 active 起止秒数、分段时码和抽帧，检查提前开口、抢先闭嘴及静音段持续动嘴。内心独白和画外音不要求对口型。抽帧精度有限，不据此判断毫秒级误差。按 expectation 检查镜尾与下镜衔接。adjacentPlans 只是邻镜预期，没有邻镜实拍证据时不能宣称切点已经连续。用 phrases 停顿和 pitchHz（有声部分前中后各三分之一的基频中位数，单位 Hz）对照 voiceDirection、intonation。多人、气声或证据不足时标注待听检。只提供台词及轨道测量数据，没有音频，不能据此断言重音、发音和情感正确。只评估可验证项目。返回单个严格 JSON 对象 ' +
      schema,
    tracking && sheet
      ? '本次还要标注画内说话人的可见嘴部供本机跟踪。增加 mouths 数组，按格序从 1 到 ' +
        tracking.samples +
        '。每个清晰格最多一条 {"frame":1,"turn":1,"x":0.5,"y":0.6,"width":0.1,"stylized":false}。turn 是对白段序号，从 1 开始，单句填 1。坐标相对该格画面（不含时间标签）左上角，x、y 为双唇开合区域中心，width 为两嘴角间距除以单格画面宽，均用 0 至 1 的比例。卡通动物的口鼻只标嘴，stylized 为 true。含同句的停顿格也要标。镜头遮挡、旁白、听众、看不清或身份不确定的格子都跳过，不猜位置。'
      : '',
    s.timing?.state === 'corrected'
      ? '复核自动校准候选片。返回额外布尔字段 rejectTiming。若嘴周有明显拉伸、残影、出现两层下巴、前景道具随嘴形变、嘴型驱动错人或无法确认可见嘴部，设为 true，并在 issues 写明理由。'
      : '',
    JSON.stringify({
      ...brief(s, index),
      scenePlan: sceneVisits(p, episode)[index].plan,
      adjacentPlans: {
        before: episode.shots[index - 1]?.expectation,
        after: episode.shots[index + 1]?.expectation,
      },
      seconds: clipDuration(s),
      timeline: shotTimeline(s),
      narration: s.dubbing?.narration,
      delivery: s.dubbing?.delivery,
      calibration: s.timing && { state: s.timing.state, segments: s.timing.segments },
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
    if (tracking && sheet) tracking.receive(row.mouths)
    if (s.timing?.state === 'corrected') audit.rejectTiming = row.rejectTiming !== false
    return { ...audit, issues: [...new Set([...audio.issues, ...audit.issues])] }
  } catch (e) {
    signal.throwIfAborted()
    return { ...base, limitation: '导演复核失败，保留本机结果。' + message(e) }
  }
}
