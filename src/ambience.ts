import { actionBeats } from './actionBeats.ts'
import type { Episode } from './types.ts'
import { actionTimeline } from './shotTimeline.ts'
import { clipDuration } from './subtitles.ts'

const rate = 48000
const tau = Math.PI * 2
const names = {
  room: '室内底声',
  outside: '户外底声',
  wind: '风声',
  ski: '雪板擦雪',
  jingle: '铜铃轻响',
  hoof: '蹄声',
  creak: '受力吱呀',
  snap: '绳索断裂',
  impact: '落地撞击',
  snore: '呼噜声',
  bark: '犬吠',
  sea: '海浪',
  rain: '雨声',
  market: '远处市集人声',
  traffic: '远处车流',
  bird: '鸟鸣',
  bell: '自行车铃',
  kettle: '茶壶轻响',
  wood: '木盒轻触',
  breath: '呼吸',
  cloth: '衣料摩擦',
  step: '脚步',
  cup: '瓷杯轻碰',
  paper: '纸张沙沙',
}
type Sound = keyof typeof names
type EpisodeInput = Pick<Episode, 'body' | 'shots'>
type Event = { kind: Sound; time: number; pan: number; gain: number; seed: number }
export type AmbiencePlan = {
  fingerprint: string
  labels: string[]
  seconds: number
  seed: number
  start: number
  fadeIn: boolean
  fadeOut: boolean
  beds: Sound[]
  events: Event[]
}

// Indexed noise lets two independently rendered shots resume the same signal at a cut.
function mix(x: number) {
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d)
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b)
  return (x ^ (x >>> 16)) >>> 0
}
function hash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return mix(h)
}
const rnd = (seed: number) => mix(seed) / 4294967296

// Only read explicit sound notes attached to the matching scene. Never scan unrelated
// action lines or dialogue for sound words (a memory of rain is not live rain).
function soundNotes(ep: EpisodeInput, first: number) {
  const clean = (s: string) => s.replace(/[【】#*]/g, ' ').trim()
  const place = (s: string) =>
    s
      .replace(/[·：:]/g, ' ')
      .replace(/(?:^|\s)(?:白天|黄昏|傍晚|清晨|夜晚|日|夜|晨|晚|昼|午|内景?|外景?)(?=\s|$)/g, '')
      .replace(/[\s·：:]/g, '')
  const target = place(ep.shots[first].scene)
  let block = { heading: '', note: '' }
  const blocks = [block]
  for (const raw of ep.body.split('\n')) {
    const line = clean(raw)
    const heading =
      /^(?:场(?:次|景)?\s*(?:[\d一二三四五六七八九十]+(?:[-－.]\d+)?)?|地点|\d+[-－]\d+)(?:[\s：:、.]+|$)/.exec(
        line,
      )
    if (heading || /^(?:日|夜|黄昏|清晨|晨|晚|昼)\s*[内外]景?\s/.test(line)) {
      block = { heading: line.slice(heading?.[0].length || 0), note: '' }
      blocks.push(block)
    }
    const note = /^(?:环境音效?|环境声(?:音)?|环境光和声音|背景音效?|音效|声音|声效)\s*[:：]\s*(.+)/.exec(
      line,
    )
    if (note) block.note += '。' + note[1]
  }
  const same = blocks.slice(1).filter((b) => target && place(b.heading) === target)
  let visit = 0
  for (let i = 0; i < first; i++)
    if (place(ep.shots[i].scene) === target && (!i || place(ep.shots[i - 1].scene) !== target)) visit++
  return (
    same[Math.min(visit, same.length - 1)] ??
    (blocks.length === 1 && ep.shots.every((s) => place(s.scene) === target)
      ? block
      : { heading: '', note: '' })
  )
}

function cue(text: string, re: RegExp) {
  let present: boolean | undefined
  for (const phrase of text.split(/[，,。；;！!？?\n]|但是|却|只有|(?:但|只)听见/)) {
    const hit = re.exec(phrase)
    if (!hit) continue
    const before = phrase.slice(0, hit.index)
    const after = phrase.slice(hit.index + hit[0].length)
    present =
      !/(?:没有|并无|不再|听不见|听不到|不可闻|未(?!来|知)|无(?!人|边|尽)|禁止|别|不许|避免|不应|不要|不$|屏住)[^。]{0,11}$/.test(
        before,
      ) &&
      !/^(?:声|声音)?(?:已经|已|渐渐|逐渐|慢慢|完全)?(?:停止|停下|停了|消失|止住|平息|静止|不再|没有|全无|止$)/.test(
        after,
      )
  }
  return present
}

const environment = {
  wind: /风声|微风|海风|大风|寒风|夜风|阵风|清风|风[吹卷雨拂过起从穿掠]|呼啸的风|风(?=[、停止已]|$)/,
  sea: /海浪|浪声|浪花|海潮|潮声|海边|海岸|沙滩|海面|海滩|海港|海上|海风/,
  rain: /雨声|雨点|雨滴|细雨|下雨|暴雨|大雨|小雨|阵雨|风雨|雨[打夜幕落淋中水]|淅沥|雨(?=[、停止已]|$)/,
  market: /市集|集市|街市|夜市|菜市场|赶集|叫卖|人声鼎沸|嘈杂人声|人群喧哗/,
  traffic: /车流|汽车声|马路|交通声|车辆驶过|车水马龙/,
  bird: /鸟[叫鸣啼声]|鸟儿[在轻欢]*[唱啼叫]|麻雀叽|莺啼|啁啾/,
  bell: /车铃|单车叮|自行车.{0,4}铃/,
  kettle: /茶壶.{0,10}(?:响|水声|沸|冒气|余温)|壶响|壶声|水壶.{0,6}(?:响|沸|冒气)/,
}
const action = {
  wood: /(?:触|敲|按|叩|碰|搭|搁|推|掀|合上|打开|放下).{0,8}(?:木盒|盒盖|木匣|木箱)|(?:木盒|盒盖|木匣).{0,7}(?:落下|轻响|叩响|合上|碰到)/,
  breath: /深吸|吸一口气|吸了口气|呼出|喘[息气]|叹[息气]|呼吸声|深呼吸|吐出一口气/,
  cloth:
    /(?:袖|衣料|衣摆|衣襟|衣角|裙摆|布料|衣袍|斗篷).{0,8}(?:摩擦|擦过|拂过|轻动|飘动|沙沙|窸窣|掠过)|(?:抖|拂|提起|甩|拉扯).{0,4}(?:衣|袖|裙)/,
  step: /脚步|走[向来到出近过进开入上动路下远]|迈[出开步]|跑[动过向近来出]|踏[上入过出]|踱步|退[了后]?[一两三几]步/,
  cup: /(?:拿起|放下|碰|举起|搁下).{0,6}(?:瓷杯|茶杯|杯子)|(?:瓷杯|茶杯|杯子).{0,5}(?:叮|落桌|轻碰|碰撞|轻响)/,
  paper:
    /(?:捏|抽|拿|翻|展开|折|递|放下|撕).{0,8}(?:纸|信封|车票|书页)|(?:信纸|纸张|书页).{0,6}(?:沙沙|翻动|作响)/,
}

export function planAmbience(ep: EpisodeInput, index: number): AmbiencePlan {
  const shot = ep.shots[index]
  const seconds = shot ? clipDuration(shot) : 0
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60) throw Error('请选择有效的短镜头。')
  let first = index,
    start = 0
  while (first > 0 && shot.scene && ep.shots[first - 1].scene === shot.scene)
    start += clipDuration(ep.shots[--first])
  const { heading, note } = soundNotes(ep, first)
  const seed = hash(shot.scene + '|' + first + '|' + heading)
  const shotSeed = mix(seed + index)
  const local = shot.description + '。' + shot.camera
  const room =
    !/室外|外景|(?:^|\s)外(?:\s|$)|门外/.test(heading + ' ' + shot.scene + ' ' + shot.camera) &&
    /室内|内景|(?:^|\s)内(?:\s|$)|茶室|书房|卧室|客厅|厨房|屋内|病房|教室|大厅|房间|走廊|咖啡馆|车厢/.test(
      heading + ' ' + shot.scene + ' ' + shot.camera,
    )
  const beds: Sound[] = [room ? 'room' : 'outside']
  const events: Event[] = []
  const silence = /万籁俱寂|一片死寂|完全无声|没有任何声音|无环境音|静音/.test(note + '。' + local)
  if (!silence) {
    if (
      cue(
        local,
        /滑雪|雪板(?:划|滑|切|擦|压|贴)|滑下雪坡|沿雪坡滑|雪橇.{0,8}(?:滑|冲|刮)|滚成.{0,4}雪球|冲上粉雪坡/,
      )
    ) {
      beds.push('ski')
    }
    for (const [kind, re] of Object.entries(environment)) {
      if (cue(local, re) ?? cue(note, re) ?? cue(ep.shots[first].description, re) ?? cue(shot.scene, re))
        beds.push(kind as Sound)
    }
    const close = /近景|特写/.test(shot.camera)
    const pan = /画右|右侧/.test(local) ? 0.2 : /画左|左侧/.test(local) ? -0.2 : rnd(shotSeed) * 0.44 - 0.22
    const add = (kind: Sound, time: number, gain = 0, side = pan) => {
      if (time < seconds - 0.04)
        events.push({
          kind,
          time,
          gain: gain + (close ? 1 : -2),
          pan: side,
          seed: mix(shotSeed + events.length),
        })
    }
    // A camera push towards a box is not somebody touching it. A second angle
    // repeating the same beat should not trigger a second impact.
    const repeat = index > first && ep.shots[index - 1].description.trim() === shot.description.trim()
    const has = (kind: keyof typeof action) =>
      (!repeat || kind === 'step') &&
      (cue(shot.description, action[kind]) ?? (index === first && cue(note, action[kind])))
    const wood = has('wood')
    const delay = Math.min(0.55, seconds * 0.16)
    if (wood) add('wood', delay * 1.08)
    if (has('breath')) add('breath', wood ? delay * 2.22 : delay)
    if (has('cloth') || (wood && /袖|衣料/.test(local) && cue(local, action.cloth) !== false))
      add('cloth', 0.04)
    if (has('cup')) add('cup', delay * 1.2)
    if (has('paper')) add('paper', delay * 1.5)
    // Short action sounds must follow the local beat. A scene note listing
    // the whole sequence must not break the rope before the shot shows it.
    const actions = actionTimeline(shot)
    const gallop = actions.find((a) => a.kind === 'gallop')
    const snaps = actions.filter((a) => a.kind === 'snap')
    const strain = actions.filter((a) => a.kind === 'creak')
    const impacts = actions.filter((a) => a.kind === 'impact')
    if (!repeat || snaps.length || strain.length || impacts.length) {
      const beats = actionBeats(shot).map((b) => b.kind)
      // A time in the shot description refers to the edited shot, in seconds.
      // A separate timing on each event avoids reusing the first timestamp.
      const at = (pattern: RegExp, fallback: number) => {
        const m = local.match(pattern)
        return m && +m[1] < seconds - 0.04 ? +m[1] : fallback
      }
      if (
        cue(local, /铜铃|铃铛|铃声叮|雪橇|驯鹿/) &&
        (cue(local, /铜铃|铃铛|铃声叮/) ?? cue(note, /铜铃|铃铛/)) &&
        !/失去牵引|倒滑|翻出/.test(local)
      ) {
        for (let t = 0.12; t < seconds - 0.2; t += 0.67 + rnd(shotSeed + Math.floor(t * 20)) * 0.48)
          add('jingle', t, -rnd(shotSeed + Math.floor(t * 10)) * 5)
      }
      if (strain.length) for (const c of strain) add('creak', c.start)
      else if (cue(local, /吱呀|嘎吱|咯吱|麻绳.{0,8}绷|绳.{0,10}毛刺|卡住|砖沿.{0,9}扭动/))
        add('creak', Math.min(seconds * 0.19, (snaps[0]?.start ?? seconds) * 0.5))
      if (
        snaps.length ||
        beats.includes('snap') ||
        cue(local, /(?:绳|缆|弦).{0,6}(?:崩断|断开|绷断|断裂|断掉|应声断)/)
      ) {
        const stretching = /逐渐|收细|变细|拉长/.test(local)
        if (stretching && !events.some((e) => e.kind === 'creak'))
          add('creak', Math.min(seconds * 0.12, (snaps[0]?.start ?? seconds) * 0.5), -4)
        if (snaps.length) for (const c of snaps) add('snap', c.start)
        else
          add(
            'snap',
            at(/(\d+(?:\.\d+)?)\s*秒(?:时)?(?:崩断|绷断|断裂|断开)/, seconds * (stretching ? 0.74 : 0.32)),
          )
      }
      if (impacts.length)
        for (const [i, c] of impacts.entries())
          add('impact', c.start, i ? -6 : /震|颤|巨响|轰/.test(local) ? 4 : 0)
      else if (
        beats.includes('impact') ||
        cue(local, /重重.{0,6}(?:摔|落|撞)|撞开|扑通|轰隆|猛地一沉|冲破/)
      ) {
        const t = at(/(\d+(?:\.\d+)?)\s*秒(?:时)?(?:触地|落地|撞击)/, seconds * 0.28)
        const heavy = beats.includes('impact') && /震|颤|巨响|轰/.test(local)
        add('impact', t, heavy ? 4 : 0)
        if (heavy) add('impact', t + 0.15, -6, -pan)
      }
      if (!impacts.length && beats.includes('roll') && /滚.{0,5}(?:圈|次)|连续翻滚/.test(local)) {
        const count = /[三3]圈/.test(local) ? 3 : 2
        for (let k = 0; k < count; k++) add('impact', seconds * (0.19 + (0.58 * k) / (count - 1)), -7 - k)
      }
      if (cue(local, /呼噜|鼾声|呼呼大睡/))
        for (let t = 0.15; t < seconds - 0.38; t += 1.85) add('snore', t, /画外|传来/.test(local) ? -5 : 0)
      if (cue(local, /汪汪|犬吠|怒吠|狂吠/)) {
        add('bark', 0.13)
        add('bark', 0.52, -2)
      }
    }
    if (
      gallop ||
      cue(local, /蹄声|马蹄|四蹄.{0,6}(?:奔|踏|跑|刨)|(?:驯鹿|马匹|骏马).{0,8}(?:飞奔|疾驰|奔跑|狂奔)/)
    ) {
      // A clustered four-beat gallop, with an audible flight phase.
      const stride = /疾驰|飞奔|狂奔|急促|冲出/.test(local) ? 0.385 : 0.59
      const stop = gallop?.end ?? seconds
      for (let t = gallop?.start ?? 0.03; t < stop; t += stride)
        for (const [beat, level] of [
          [0, -1],
          [0.19, -4],
          [0.35, -3],
          [0.54, 0],
        ])
          if (t + stride * beat < stop) add('hoof', t + stride * beat, level, pan + (beat > 0.3 ? 0.1 : -0.1))
    } else if (has('step')) {
      const pace = /跑|快步|急促/.test(local) ? 0.34 : 0.58
      const limit = /一步/.test(local) ? 1 : /两步/.test(local) ? 2 : Math.ceil(seconds / pace)
      for (let i = 0; i < limit; i++)
        add(
          'step',
          0.1 + pace * i + rnd(shotSeed + i) * 0.05,
          -rnd(i + shotSeed) * 3,
          pan + (i % 2 ? 0.06 : -0.06),
        )
    }
  }
  const plan = {
    seconds,
    start,
    seed,
    beds,
    events,
    fadeIn: index === first,
    fadeOut: ep.shots[index + 1]?.scene !== shot.scene,
  }
  const labels = [...new Set([...beds, ...events.map((e) => e.kind)])].map((k) => names[k])
  return { ...plan, labels, fingerprint: 'amb2-' + hash(JSON.stringify([plan, local])).toString(36) }
}

const amplitude = (db: number) => 10 ** (db / 20)
const clamp = (x: number) => Math.max(0, Math.min(1, x))
function noise(seed: number, low: number, high: number) {
  const a = Math.exp((-tau * low) / rate),
    b = Math.exp((-tau * high) / rate)
  // Exact variance of the difference of two lowpasses driven by the same white noise.
  const gain = Math.sqrt(12 / ((1 - a) / (1 + a) + (1 - b) / (1 + b) - (2 * (1 - a) * (1 - b)) / (1 - a * b)))
  let l = 0,
    h = 0,
    smoothed = 0
  return (i: number) => {
    const x = rnd(seed + i) - 0.5
    l = l * a + (1 - a) * x
    h = h * b + (1 - b) * x
    smoothed = b * smoothed + (1 - b) * (h - l)
    return smoothed * gain
  }
}

type Stereo = [Float32Array, Float32Array]
// Set the acoustic level of each sound separately. No per-shot normalisation, which
// would cause room tone to pump at every edit. A few early reflections soften contacts.
function place(
  out: Stereo,
  at: number,
  seconds: number,
  db: number,
  pan: number,
  sound: (t: number, i: number) => number,
  distant = false,
) {
  const n = Math.round(seconds * rate)
  const data = new Float32Array(n)
  let power = 0
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const sample = sound(t, i) * Math.min(1, t / 0.0015, (seconds - t) / 0.024)
    data[i] = sample
    power += sample * sample
  }
  const scale = amplitude(db) * Math.sqrt(n / Math.max(power, 0.001))
  function send(channel: number, delay: number, gain: number) {
    const dest = out[channel]
    const start = Math.round((at + delay) * rate)
    const end = Math.min(n, dest.length - start)
    for (let i = Math.max(0, -start); i < end; i++) dest[start + i] += data[i] * gain * scale
  }
  for (let side = 0; side < 2; side++) {
    const p = side ? pan : -pan
    send(side, 0.00032 * Math.max(0, -p), Math.sqrt(1 + p))
    send(side, 0.0125 + side * 0.005, distant ? 0.27 : 0.12)
    send(side, 0.039 - side * 0.007, distant ? 0.19 : 0.07)
    if (distant) send(side, 0.063 + side * 0.011, 0.12)
  }
}

function foley(out: Stereo, e: Event) {
  const { kind, seed, time, gain, pan } = e
  const r = rnd(seed)
  function ring(freq: number, decay: number) {
    const slide = 0.986 + r * 0.028
    return (t: number) => Math.sin(tau * t * freq * slide) * Math.exp(-t / decay)
  }
  function contact(freq: number, db: number, delay: number, duration: number) {
    const low = ring(freq, 0.024),
      high = ring(freq * 1.74, 0.019),
      scrape = noise(seed, 100, 1100)
    place(
      out,
      time + delay,
      duration,
      db + gain,
      pan,
      (t, i) => low(t) + 0.68 * high(t) + 0.54 * scrape(i) * Math.exp(-t / 0.016),
    )
  }
  if (kind === 'jingle') {
    // Simultaneous, irregular metal contacts sound like sleigh bells.
    for (let j = 0; j < 5; j++) {
      const freq = 1950 + rnd(seed + j * 3) * 1680
      const tones = [ring(freq, 0.047), ring(freq * 1.036, 0.042), ring(freq * 1.9, 0.026)]
      const shake = noise(mix(seed + j), 2900, 9800)
      place(
        out,
        time + rnd(seed + j * 3 + 1) * 0.16,
        0.29,
        -51 + gain - j * 0.6,
        pan,
        (t, i) => tones[0](t) + 0.85 * tones[1](t) + 0.46 * tones[2](t) + 1.7 * shake(i) * Math.exp(-34 * t),
      )
    }
  } else if (kind === 'hoof') {
    contact(102 + r * 34, -33, 0, 0.122)
    const spray = noise(seed, 450, 4100)
    place(out, time, 0.19, -39 + gain, pan, (t, i) => spray(i) * Math.sin((Math.PI * t) / 0.19) ** 2)
  } else if (kind === 'creak') {
    const rub = noise(seed, 420, 2450)
    place(out, time, 0.92, -36 + gain, pan, (t, i) => {
      const phase = tau * (138 * t + 70 * t * t) + 2 * Math.sin(26 * t) + 0.22 * Math.sin(170 * t)
      return (
        (Math.sin(phase) + 0.47 * Math.sin(phase * 2) + 0.33 * rub(i)) *
        Math.sin((Math.PI * t) / 0.92) ** 2 *
        (0.7 + 0.3 * Math.sin(97 * t))
      )
    })
  } else if (kind === 'snap' || kind === 'impact') {
    const snap = kind === 'snap'
    const burst = noise(seed, snap ? 680 : 50, snap ? 7900 : 870)
    contact(snap ? 258 : 75, snap ? -29 : -35, 0, 0.15)
    place(
      out,
      time,
      0.48,
      (snap ? -32 : -35) + gain,
      pan,
      (t, i) =>
        burst(i) * Math.exp(-(snap ? 39 : 11) * t) +
        Math.sin((tau * (snap ? 530 : 100) * Math.log(1 + 5 * t)) / 5) * Math.exp(-17 * t),
    )
  } else if (kind === 'snore' || kind === 'bark') {
    const bark = kind === 'bark'
    const air = noise(seed, 200, 1450)
    const length = bark ? 0.31 : 1.22
    place(out, time, length, (bark ? -30 : -36) + gain, pan, (t, i) => {
      const u = t / length
      const phase =
        tau * (bark ? (220 + r * 40) * t + 6 * u * u - 15 * u ** 3 : (78 + r * 10) * t + 8 * u * u) +
        0.19 * Math.sin(170 * t)
      const rough = Math.tanh(2 * Math.sin(phase) + Math.sin(phase * 2.02) + 0.6 * Math.sin(phase * 3))
      return (
        (rough + air(i) * (bark ? 0.27 : 0.52)) *
        Math.sin(Math.PI * u) ** 1.7 *
        (bark ? 1 : 0.65 + 0.35 * Math.sin(132 * t))
      )
    })
  } else if (kind === 'wood') {
    contact(212, -39, 0, 0.145)
    contact(319, -47, 0.076 + r * 0.042, 0.105)
  } else if (kind === 'step') {
    contact(93, -36, 0, 0.24)
    contact(149, -43, 0.064, 0.13)
    const scuff = noise(seed, 280, 2300)
    place(out, time, 0.21, -44 + gain, pan, (t, i) => scuff(i) * Math.sin((Math.PI * t) / 0.21) ** 3)
  } else if (kind === 'kettle' || kind === 'cup' || kind === 'bell') {
    const bell = kind === 'bell',
      kettle = kind === 'kettle'
    const freq = bell ? 2180 + 310 * r : kettle ? 980 + r * 310 : 1642
    const hiss = noise(seed, 850, 3900)
    for (let j = 0; j < (bell ? 2 : 1); j++) {
      const main = ring(freq - j * 8, bell ? 0.21 : kettle ? 0.017 : 0.082)
      const high = ring(freq * (bell ? 1.63 : 2.02), bell ? 0.114 : 0.052)
      const secondary = ring(freq * (bell ? 1.008 : 0.428), bell ? 0.23 : 0.035)
      place(
        out,
        time + j * (0.16 + r * 0.08),
        bell ? 1.13 : kettle ? 0.12 : 0.45,
        (bell ? -49 : kettle ? -53 : -40) + gain - j,
        pan - j * 0.08,
        (t, i) =>
          main(t) + (kettle ? 0.75 * hiss(i) * Math.exp(-t / 0.011) : 0.37 * high(t) + 0.46 * secondary(t)),
        bell,
      )
    }
  } else if (kind === 'bird') {
    for (let j = 0; j < 2; j++) {
      const f = 1900 + 1180 * r + j * 380
      place(
        out,
        time + j * 0.21,
        0.13,
        -47 + gain,
        pan,
        (t) => Math.sin(tau * t * (f + 4900 * t - 19500 * t * t)) * Math.sin((Math.PI * t) / 0.13) ** 2,
        true,
      )
    }
  } else {
    const breath = kind === 'breath',
      paper = kind === 'paper'
    const s = noise(seed, breath ? 630 : 1280, breath ? 2010 : paper ? 7100 : 3620)
    const duration = (breath ? 0.68 : paper ? 0.36 : 0.31) + r * 0.09
    place(
      out,
      time,
      duration,
      (breath ? -46 : paper ? -43 : -47) + gain,
      pan,
      (t, i) =>
        s(i) *
        Math.sin((Math.PI * t) / duration) ** 2 *
        (1 + (breath ? 0.08 : 0.52) * Math.sin((paper ? 175 : 64) * t)),
    )
  }
}

// Vary vowel resonances and the contour of each soft syllable in a distant exchange.
// The pulse train is a simple glottal source. No text is spoken or recorded.
function formant(hz: number, width: number) {
  const a = Math.exp((-Math.PI * width) / rate)
  const pole = 2 * a * Math.cos((tau * hz) / rate)
  const strength = (1 - a) * Math.sin((tau * hz) / rate)
  let y = 0,
    z = 0
  return (x: number) => {
    const next = strength * x + pole * y - a * a * z
    z = y
    y = next
    return next
  }
}

function chatter(out: Stereo, t: number, s: number, pan: number, accent: boolean) {
  const pitch = 105 + 134 * rnd(s + 2)
  const level = (accent ? -43 : -51) - rnd(s + 4) * 6
  let x = t
  const count = 2 + Math.floor(rnd(s + 6) * 4)
  for (let k = 0; k < count; k++) {
    const j = mix(s + k)
    const [f1, f2] = [
      [700, 1100],
      [385, 1640],
      [490, 830],
      [570, 1370],
      [325, 910],
    ][j % 5]
    const a = formant(f1, 105),
      b = formant(f2, 148)
    const air = noise(j, 310, 1270)
    const duration = 0.124 + rnd(j + 1) * 0.143 + (accent && k === count - 1 ? 0.12 : 0)
    const f = pitch * (0.84 + 0.26 * rnd(j + 2))
    const slope = 0.4 * (rnd(j + 3) - 0.61)
    let phase = 0
    place(
      out,
      x,
      duration,
      level - 3 * rnd(j + 4),
      pan,
      (z, i) => {
        const u = z / duration
        phase =
          (phase + (f / rate) * (1 + u * slope + 0.029 * Math.sin(z * 41) + 0.017 * Math.sin(z * 73))) % 1
        const pulse =
          phase < 0.54
            ? 0.34 * Math.sin((Math.PI * phase) / 0.54)
            : phase < 0.78
              ? -Math.sin((Math.PI * (phase - 0.54)) / 0.48)
              : 0
        const signal = pulse + 0.068 * air(i)
        return (a(signal) + 0.63 * b(signal) + 0.011 * air(i + 1)) * clamp(u * 7) * clamp((1 - u) * 3)
      },
      true,
    )
    x += duration + rnd(j + 5) * 0.04 - 0.014
  }
}

// A scene-level clock keeps distant events and their decay across shot boundaries.
async function surrounding(plan: AmbiencePlan, out: Stereo, kind: Sound, yieldTask: () => Promise<void>) {
  const market = kind === 'market',
    rain = kind === 'rain'
  const spacing = market ? 0.135 : rain ? 0.065 : kind === 'bird' ? 3.6 : kind === 'bell' ? 6.6 : 1.78
  const seed = mix(plan.seed + hash(kind))
  for (
    let k = Math.max(0, Math.floor((plan.start - 1.8) / spacing) - 1);
    k * spacing < plan.start + plan.seconds;
    k++
  ) {
    const s = mix(seed + k)
    const r = rnd(s)
    const t = k * spacing + Math.min(0.22, spacing * 0.3) + r * Math.min(0.95, spacing * 0.62) - plan.start
    if (t >= plan.seconds || t < -1.8) continue
    const pan = rnd(s + 1) * 1.44 - 0.72
    if (market) {
      chatter(out, t, s, pan, k % 24 === 0)
      // Yield within busy scenes so cancellation also works on long shots.
      if (k % 8 === 7) await yieldTask()
    } else if (rain) {
      const drop = noise(s, 1200, 6200)
      place(out, t, 0.061, -54 - r * 5, pan, (x, i) => drop(i) * Math.exp(-x / 0.011))
    } else foley(out, { time: t, kind, pan, seed: s, gain: -r * 2 })
  }
}

export async function renderAmbience(plan: AmbiencePlan, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted()
  if (!Number.isFinite(plan.seconds) || plan.seconds <= 0 || plan.seconds > 60)
    throw Error('环境音时长无效。')
  const length = Math.round(plan.seconds * rate)
  const out: Stereo = [new Float32Array(length), new Float32Array(length)]
  const origin = Math.round(plan.start * rate)
  const room = plan.beds.includes('room')
  const distant = room ? -5 : 0
  const layers: [number, number, number, number][] = [
    [85, room ? 470 : 1200, room ? -53 : -47, 0.27],
    [680, room ? 1850 : 4050, room ? -66 : -57, 0.31],
  ]
  if (plan.beds.includes('wind'))
    layers.push([58, 560, -41 + distant, 0.64], [850, 2800, -52 + distant, 0.62])
  if (plan.beds.includes('ski'))
    layers.push([95, 510, -35, 0.37], [560, 4400, -36, 0.62], [3000, 9000, -47, 0.8])
  if (plan.beds.includes('rain')) layers.push([180, 7200, -40 + distant, 0.12])
  if (plan.beds.includes('sea')) layers.push([53, 470, -39 + distant, 0.39], [360, 5400, -43 + distant, 0.79])
  if (plan.beds.includes('market')) layers.push([118, 680, -51, 0.27])
  if (plan.beds.includes('traffic')) layers.push([60, 440, -42 + distant, 0.55])
  const yieldTask = async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    signal?.throwIfAborted()
  }
  for (let ch = 0; ch < 2; ch++) {
    const dest = out[ch]
    if (plan.beds.includes('ski')) {
      const edge = noise(mix(plan.seed + 168 + ch), 320, 6900)
      const rough = noise(mix(plan.seed + 171 + ch), 8, 65)
      for (let i = 0; i < length; i++) {
        const t = (origin + i) / rate
        const turn = Math.cos(t * 2.9 + ch * 0.32)
        const pressure = Math.max(0, turn) ** 3
        dest[i] += edge(i + origin) * amplitude(-32) * pressure * (0.55 + 0.4 * Math.abs(rough(i + origin)))
      }
    }
    for (const [lo, hi, db, depth] of layers) {
      const seed = mix(plan.seed + lo + ch * 313)
      const band = noise(seed, lo, hi)
      const amp = amplitude(db)
      const phase = rnd(plan.seed + lo) * tau
      for (let i = -Math.round(rate * 0.045); i < 0; i++) band(origin + i)
      for (let i = 0; i < length; i++) {
        const n = i + origin
        const t = n / rate
        dest[i] +=
          band(n) *
          amp *
          (1 + depth * (0.67 * Math.sin(t * 1.37 + phase) + 0.33 * Math.cos(t * 0.72 + ch * 0.23)))
        if (i && i % (rate * 4) === 0) await yieldTask()
      }
    }
    await yieldTask()
  }
  for (const kind of plan.beds) {
    if (['bird', 'market', 'rain', 'bell', 'kettle'].includes(kind)) {
      await surrounding(plan, out, kind, yieldTask)
      await yieldTask()
    }
  }
  for (const e of plan.events) foley(out, e)
  const buffer = new ArrayBuffer(44 + length * 4)
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  const tag = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset)
  tag(0, 'RIFF')
  view.setUint32(4, buffer.byteLength - 8, true)
  tag(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 2, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, length * 4, true)
  for (let i = 0; i < length; i++) {
    const fade = Math.min(
      plan.fadeIn ? clamp(i / (rate * 0.085)) : 1,
      plan.fadeOut ? clamp((length - i - 1) / (rate * 0.18)) : 1,
    )
    for (let ch = 0; ch < 2; ch++) {
      const v = out[ch][i] * fade
      view.setInt16(44 + 4 * i + ch * 2, Math.round(30000 * Math.tanh(v * 1.1)), true)
    }
  }
  return new Blob([buffer], { type: 'audio/wav' })
}
