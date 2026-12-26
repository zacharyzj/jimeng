import { deliveries, deliveryFor } from './performance.ts'
import { formatTimecode, shotAudioCueInfo, type AudioPlan } from './audioVideo.ts'
import { simpleScenesEnabled } from './simpleScenes.ts'
import { classifyStoryboard } from './storyboardTier.ts'
import type { Asset, Episode, Project, Shot, Task } from './types.ts'

// Offline writing is a worked example. Analysis and shot breakdown below operate
// on the actual script, including imported scripts that never used the example.
function example(p: Project, i: number) {
  const simple = simpleScenesEnabled(p)
  const reference = p.references.find((r) => r.type === 'text')?.data || ''
  const premise = (p.prompt || reference).trim()
  const coastal = /潮汐来信|登船|码头/.test(premise)
  const period = /古装|古风|王朝|江湖|侠客|仙侠/.test(premise)
  const title =
    premise.match(/《([^》]+)》/)?.[1] || (coastal ? '潮汐来信' : period ? '驿外故人' : '无名来信')
  const lead =
    premise.match(
      /(?:女主角?|主人公|主角)[叫名为：: ]*([\p{Script=Han}]{2,4}?)(?=[是在和与，。 、]|$)/u,
    )?.[1] || '林晚'
  const partner =
    premise.match(/(?:男主角?|不要让)[叫名为：: ]*([\p{Script=Han}]{2,4}?)(?=[是登在和与，。 、]|$)/u)?.[1] ||
    (period ? '陆青' : '陈屿')
  const n = p.episodes.length
  const first = i === 0
  const last = i === n - 1
  const origin = coastal ? '海湾邮局' : period ? '青石驿站' : '街角书店'
  const place = coastal ? '渡轮码头' : period ? '古渡口' : '钟楼广场'
  const warning = coastal ? `明天不要让${partner}登船。` : `天亮之前，一定要找到${partner}。`
  const clue = ['邮戳', '纸背的水印', '信封的夹层', '一枚褪色的指纹'][(i + 3) % 4]
  const time = `${Math.floor((i * 180) / n)} 分钟`
  const name = first ? '十年后的邮戳' : last ? '收信人' : `来信之后的第 ${time}`
  const opening = coastal
    ? `台风封港前夜，邮递员${lead}收到一封来自十年后的亲笔信。${warning}`
    : premise.slice(0, 120) || '所有人都忘了那一个雨夜，只有一封信留下了证据。'
  const event = first
    ? simple
      ? `在${place}，${lead}最后一刻抓住了${partner}的手。`
      : `${lead}赶到${place}，在最后一刻抓住${partner}的手。`
    : last
      ? `${place}的钟停了。${lead}低头，脚下的石板裂开一条细缝，浑浊的水涌了上来。`
      : `${lead}从${clue}里读出一组数字。那是${place}的坐标，后面还有一行倒计时。只剩 ${180 - Math.floor((i * 180) / n)} 分钟。`
  const twist = last
    ? `${simple ? '两人离开后，身后传来地面塌陷的闷响。' : '两人离开后，地面塌陷。'}信纸浮出最后一行字，原来${partner}才是被派来救${lead}的人。`
    : first
      ? `雨水浸透信封，另一行署名隐约出现。那是${partner}的笔迹。`
      : `${partner}用手指轻轻擦过纸面，一幅${place}的地图浮出。两个人所在的位置被画上了红叉。`
  const outline = `${first ? opening : ''}${event}\n${twist}`
  const custom = p.episodes[i].outline.trim()
  const outfit = period ? '青色斗篷' : '黄色雨衣'
  const coat = period ? '墨色长袍' : '深蓝夹克'
  const arrival = `场${i + 1}-1 夜 内 ${origin}
出场人物：${lead}（${period ? '青布长衫' : '白衬衫'}）
△ ${simple ? '窗外传来雨声。暖黄的灯光下，一封信从门缝下滑进来。' : '雨点敲打窗棂。桌角的灯突然暗了，一封信从门缝下滑进来。'}
△ ${lead}${simple ? '拂去' : '蹲下身，把马尾拨到肩后，拂开'}信封上的水珠。收件人和寄件人是同一个名字。
${lead}（低声）：是我的字……日期怎么会在十年后？
△ 她将信纸举到灯下，指尖捏出一道折痕。
${lead}（念）：${warning}
△ 远处钟声骤响。她一把抓起${outfit}${simple ? '。画外响起关门声。' : '，冲向门外。'}\n\n`
  const goodbye = coastal
    ? `△ 渡轮的汽笛远去。信纸背面，一行新字在晨光里慢慢显出来。\n${lead}（画外音）：你把他留下了。十年后的今天，我终于又能自己走到海边了。`
    : `△ 信纸背面缓缓浮出最后一句话。\n${partner}（画外音）：十年前来不及告诉你。今天，换我来接你。`
  const body =
    (first ? arrival : '') +
    `场${i + 1}-${first ? 2 : 1} 晨 外 ${place}
出场人物：${lead}（${outfit}）、${partner}（${coat}）
△ ${simple ? `晨光平稳地落在${partner}背上。画外传来雨声。` : `风卷着细雨，路面映着微弱的晨光。${partner}背对来路，抬脚跨过一道积水。`}
△ ${custom && custom !== outline ? custom : event}
${lead}（喘息）：${first ? '等一下！你看这封信。' : last ? '你听见了没有？这下面好像有水声。' : '这些数字，到底是什么意思？'}
△ ${partner}回头，目光在她被冻得发白的手上停了一瞬。
${partner}：${last ? '别站在那里。往我这边走，快！' : '把信给我。再晚就来不及了。'}
△ ${last ? (simple ? '他拉她退到一旁。画外传来地面塌陷的闷响。她望向刚才站过的地方。' : '他拉她后退两步。一声闷响盖过了钟声，刚刚站过的地面轰然塌陷。') : twist}
${lead}：${last ? '我一直以为，要救的人是你。' : first ? '你怎么会在信上签过名？' : '被标出来的是我们？'}
${last ? goodbye : '△ 他抬眼望向远处。画面切黑。'}`
  return { title, episode: { title: name, outline, body } }
}

type Scene = {
  place: string
  heading: string
  cast: Map<string, string>
  props: Set<string>
  beats: { action: string; dialogue: string }[]
}

function sceneHeading(line: string) {
  const label =
    /^(?:场(?:景|次)?\s*(?:[\d一二三四五六七八九十]+(?:[-－.]\d+)?)?|地点|\d+[-－]\d+)(?:[\s：:、.]+|$)/
  const time = /(?:^|\s)(?:白天|黄昏|清晨|傍晚|日|夜|晨|晚|午|昼|内景?|外景?)(?=\s|$)/g
  const clean = line.replace(/[【】·]/g, ' ').trim()
  if (!label.test(clean) && !/^(?:[日夜晨晚午昼]\s*[内外]|[内外]\s*[日夜]|[内外]景\s)/.test(clean)) return
  return clean
    .replace(label, '')
    .replace(/^([日夜晨晚午昼])([内外])/, '$1 $2')
    .replace(/^([内外])([日夜])/, '$1 $2')
    .replace(time, '')
    .trim()
}

const clothing = /衣|衫|袍|裙|服|夹克|西装|婚纱|校服|斗篷|外套|制服|盔甲/
const reserved =
  /^(?:旁白|画外音|对白|动作|音效|字幕|镜头|音乐|出场|时间|环境|场景描述|描述|转场|道具|角色|人物|画面|OS|BGM)$/
const dialogue = /^([\p{Script=Han}A-Za-z·]{1,12})(?:[（(][^）)]*[）)])?\s*[：:]\s*\S/u

function breakdown(episode: Episode): Scene[] {
  const scenes: Scene[] = []
  let current: Scene | undefined
  for (const raw of episode.body.split('\n')) {
    const line = raw
      .trim()
      .replace(/^[#*]+|\*+$/g, '')
      .trim()
    if (!line) continue
    const place = sceneHeading(line)
    if (!current || place !== undefined) {
      if (!current || current.beats.length || current.cast.size || current.props.size) {
        current = { place: '未注明地点', heading: '', cast: new Map(), props: new Set(), beats: [] }
        scenes.push(current)
      }
      if (place !== undefined) {
        current.place = place || '未注明地点'
        current.heading = line
        continue
      }
    }
    const list = line.match(/^【?(出场人物|出场角色|出场|人物|角色|道具)[】\s]*[：:]\s*(.+?)】?$/)
    if (list) {
      for (const item of list[2].match(/(?:[^（(，,、；;]|[（(][^)）]*[)）])+/g) || []) {
        if (list[1] === '道具') {
          if (item.trim()) current.props.add(item.trim())
          continue
        }
        const person = item.trim().match(/^([^（(\s]+)\s*(?:[（(]([^）)]+)[）)])?/)
        if (person && !reserved.test(person[1]) && person[1] !== '无')
          current.cast.set(person[1], person[2] || '')
      }
      continue
    }
    const name = line.match(dialogue)?.[1]
    if (name && !reserved.test(name) && !current.cast.has(name)) current.cast.set(name, '')
    for (const object of line.match(
      /信封|信纸|手机|钥匙|怀表|戒指|项链|手表|照片|日记本|雨伞|船票|录音机/g,
    ) || [])
      current.props.add(object)
    const speech = name && (!reserved.test(name) || /旁白|画外音/.test(name))
    const action = line.replace(/^[△▲]\s*/, '')
    if (action) current.beats.push(speech ? { action: '', dialogue: line } : { action, dialogue: '' })
  }
  return scenes
}

function analyze(episodes: Episode[]) {
  const assets = new Map<string, Asset>()
  episodes.forEach((episode, i) => {
    function add(kind: Asset['kind'], name: string, variant: string, description: string) {
      const key = JSON.stringify([kind, name, variant])
      const asset = assets.get(key)
      if (!asset)
        assets.set(key, { id: crypto.randomUUID(), kind, name, variant, description, episodes: [i + 1] })
      else if (!asset.episodes.includes(i + 1)) asset.episodes.push(i + 1)
    }
    for (const scene of breakdown(episode)) {
      const actions = scene.beats.map((b) => b.action).filter(Boolean)
      add('scene', scene.place, '', [scene.heading || scene.place, actions[0]].filter(Boolean).join('。'))
      for (const [name, note] of scene.cast) {
        const action = actions.find((line) => line.includes(name)) || ''
        const costume = action.split(name)[1]?.match(/^(?:身穿|穿着|穿上|换上|披着)([^，。、\s]{1,10})/)?.[1]
        const variant = costume || (clothing.test(note) ? note : '日常造型')
        add('character', name, variant, `${name}，${note || variant}。出场地点为${scene.place}。${action}`)
      }
      for (const prop of scene.props) {
        const cue = actions.find((line) => line.includes(prop))
        add('prop', prop, '', `${scene.place}中的${prop}。${cue || ''}`)
      }
    }
  })
  return [...assets.values()]
}

// Keep the imported scene and line order. The simplified breakdown only
// changes what the camera sees; dialogue is split without rewriting the text.
function simpleShots(scene: Scene, limit: number): Shot[] {
  const shots: Shot[] = []
  const cast = [...scene.cast.keys()]
  let focus = cast.length <= 2 ? cast : []
  let timeCue = ''
  function mentioned(text: string) {
    const names = cast.filter((name) => text.includes(name))
    for (const role of text.match(/内侍|轿夫|侍卫|侍从|宫女|女官|随从/g) || []) {
      const matches = cast.filter((name) => name.endsWith(role))
      names.push(matches.length === 1 ? matches[0] : role)
    }
    return [...new Set(names)]
  }
  function take(camera: string, characters: string[], description: string, line = '') {
    description = timeCue + description
    timeCue = ''
    const seconds = Math.ceil((line || description).length / (line ? 5 : 9))
    shots.push({
      id: crypto.randomUUID(),
      scene: scene.place,
      camera: camera + ' · 固定',
      description,
      characters,
      dialogue: line,
      seconds: Math.min(limit, Math.max(3, seconds)),
    })
  }
  for (const beat of scene.beats) {
    if (beat.dialogue) {
      const speaker = beat.dialogue.match(dialogue)?.[1]
      const voice = !speaker || /旁白|画外音|[（(](?:画外|内心|OS|VO)/i.test(beat.dialogue.split(/[：:]/)[0])
      if (!voice) focus = [speaker]
      const chars = [...beat.dialogue]
      const width = limit * 5
      for (let i = 0; i < chars.length; i += width) {
        const part = chars.slice(i, i + width).join('')
        if (voice) take('局部特写', [], '原地取景，保持环境光线，台词从画外传来。', part)
        else take('近景', focus, speaker + '说话，焦点落在面部。', part)
      }
      continue
    }
    const procession = /抬.{0,12}(?:轿|凤驾|步辇|肩舆)|群像|人群|众人|队伍|列队|分列|跪迎|跪伏/.test(
      beat.action,
    )
    const complex = procession || mentioned(beat.action).length > 2
    const clauses = beat.action
      .split(complex ? /[，,。！？；!?;]/ : /[。！？；!?;]/)
      .map((c) => c.trim())
      .filter(Boolean)
    // Keep a time cue, surroundings and lights in a single establishing shot.
    // A comma in a description is not necessarily a change of action.
    if (complex) {
      const timeOnly = /^(?:深夜|夜晚|清晨|黄昏|傍晚|黎明|正午|白天|夜幕降临)$/
      const environment = /宫灯|灯笼|灯光|光线|月光|阳光|高墙|宫墙|朱墙|屋檐|长廊|窗外|天色/
      let opening = 0
      for (const part of clauses) {
        if (
          (!timeOnly.test(part) && !environment.test(part)) ||
          mentioned(part).length ||
          /抬|跪|行走|说|跑|推门|队伍|人群/.test(part)
        )
          break
        opening++
      }
      if (opening === 1 && clauses.length > 1 && timeOnly.test(clauses[0])) {
        timeCue = clauses.shift() + '，'
      } else if (opening > 1) {
        const setting = clauses.splice(0, opening)
        take('环境中景', [], setting.join('，') + '。只取一处前景，其余背景虚化。')
      }
    }
    for (const action of clauses) {
      const named = mentioned(action)
      const carrying = /抬(?!头|眼|眸|手|脚|腿|脸)([着起]?)(.{0,12}?(?:轿子?|凤驾|步辇|肩舆))(.*)/.exec(
        action,
      )
      const reaction = /跪迎|跪伏|跪下|俯首|垂首|侧目|回望|注视/.exec(action)
      if (/空镜|无人出镜/.test(action)) {
        take('中景', [], action)
      } else if (carrying) {
        // Only the subject before the verb is lifting. Never infer bearers
        // or spectators from the scene-wide cast list.
        const bearers = mentioned(action.slice(0, carrying.index))
        focus = bearers.length ? bearers.slice(0, 2) : ['抬轿人']
        const [, verb, vehicle, movement] = carrying
        const lift = verb === '起' ? '抬起' : '托住'
        take('肩部特写', focus, focus.join('、') + '用肩头' + lift + vehicle + '的抬杆，肩上衣料受压。')
        const sound = /停|不动/.test(movement) ? '画外脚步声停住' : '画外传来负重的脚步声'
        take('局部特写', [], vehicle + movement + '，只取轿帘下沿的细节，' + sound + '。')
      } else if (reaction && procession) {
        const observers = mentioned(action.slice(0, reaction.index))
        focus = observers.length ? observers.slice(0, 2) : ['在场者']
        take('反应近景', focus, focus.join('、') + action.slice(reaction.index) + '。')
      } else if (!named.length && /传来|响起|铃声|钟声|脚步声|闷响/.test(action) && shots.length) {
        shots[shots.length - 1].description += ' 画外声，' + action + '。'
      } else if (named.length > 2) {
        // Split a list of co-subjects, never replace an interaction such as
        // "甲护住乙，挡在丙面前" with a guessed action shared by the three.
        const parts = action.split(/[、和与及]/)
        const end = parts.pop()!
        const last = named.find((name) => end.startsWith(name))
        if (!last || parts.length < 2 || !parts.every((name) => named.includes(name))) {
          focus = named.slice(0, 2)
          take('中近景', focus, action + '。')
          continue
        }
        const movement = end.slice(last.length)
        const actors = [...parts, last]
        for (let i = 0; i < actors.length; i += 2) {
          focus = actors.slice(i, i + 2)
          take('局部特写', focus, focus.join('、') + movement + '，其余动作留在画外。')
        }
      } else {
        if (named.length) focus = named
        take(procession ? '局部特写' : '中近景', procession ? named : focus, action + '。')
      }
    }
  }
  return shots.map((shot, i): Shot => {
    const next = shots[i + 1]
    const delivery = deliveryFor(shot, shot.dialogue, false)
    const end =
      next?.scene === shot.scene
        ? '镜尾保持视线、动作方向和环境声，接下一镜。'
        : '动作有落点，切场前自然收声。'
    return {
      ...shot,
      expectation: (shot.dialogue ? '说话者开口，听者保持反应。' : '完整呈现动作起因和落点。') + end,
      ...(shot.dialogue
        ? {
            voiceDirection: delivery === 'neutral' ? '自然对话，按标点停顿。' : deliveries[delivery],
            intonation:
              delivery === 'startled'
                ? '先扬后落'
                : delivery === 'questioning'
                  ? '上扬'
                  : delivery === 'tender'
                    ? '下落'
                    : '自然',
          }
        : {}),
    }
  })
}

function direct(episode: Episode, limit: number, simple: boolean) {
  const shots: Shot[] = []
  for (const scene of breakdown(episode)) {
    if (simple) {
      shots.push(...simpleShots(scene, Math.max(3, Math.min(limit, 5))))
      continue
    }
    let first = true
    const cast = [...scene.cast.keys()]
    for (const beat of scene.beats) {
      const words = beat.dialogue || beat.action
      const width = Math.max(8, limit * (beat.dialogue ? 5 : 9))
      const speaker = beat.dialogue.match(dialogue)?.[1]
      const chars = [...words]
      for (let start = 0; start < chars.length; start += width) {
        const part = chars.slice(start, start + width).join('')
        const camera = first ? '全景 · 缓慢推入' : beat.dialogue ? '近景 · 过肩固定' : '中景 · 跟拍'
        const onScreen = cast.filter((name) => name === speaker || part.includes(name))
        shots.push({
          id: crypto.randomUUID(),
          scene: scene.place,
          camera,
          characters: first || !onScreen.length ? cast : onScreen,
          description: speaker ? `${speaker}开口，焦点落在说话者的神情和视线上。` : part,
          dialogue: beat.dialogue ? part : '',
          seconds: Math.min(limit, Math.max(3, Math.ceil(part.length / (speaker ? 5 : 9)))),
        })
        first = false
      }
    }
  }
  if (!shots.length) throw new Error('当前集没有可拆分的动作或对白，请先补全正文。')
  return classifyStoryboard(shots, episode.shots)
}

function audioDemo(p: Project, plan: AudioPlan, task: Task, index: number, note: string): Partial<Project> {
  const episodes = [...p.episodes]
  const baseTitle = plan.fileName.replace(/\.[^.]+$/, '').trim() || '音频短片'
  const lead = '林昼'
  const places = ['雨夜霓虹站台', '旧胶片天台', '逆光长廊']
  if (task === 'outline') {
    const segSummary = plan.sections
      .map(
        (s, i) =>
          `[${formatTimecode(s.start)}–${formatTimecode(s.end)} ${s.label}] ${lead}在${places[i % places.length]}随${s.energy === 'high' ? '强拍爆发推进' : s.energy === 'low' ? '静谧节奏铺陈' : '律动切换场景'}。`,
      )
      .join(' ')
    return {
      title: p.title && p.title !== '新剧本' ? p.title : baseTitle,
      episodes: episodes.map((e, i) =>
        i === 0
          ? {
              ...e,
              title: e.title || `${baseTitle} · 节奏短片`,
              outline:
                `按音频「${plan.fileName}」（${formatTimecode(plan.duration)}，${plan.bpm} BPM）与「${p.style.name}」风格编排的视觉短片。${segSummary}` +
                (note ? `\n创作要求：${note}` : ''),
            }
          : e,
      ),
    }
  }
  if (task === 'body') {
    const scenes = plan.sections.map((s, i) => {
      const place = places[i % places.length]
      const lyric = plan.timedLyrics?.find((l) => l.start >= s.start - 0.3 && l.start < s.end)?.text
      const transition =
        s.energy === 'high' ? '踩强拍硬切进入高光镜头' : i === 0 ? '黑屏渐显随首拍入画' : '匹配剪辑顺势转场'
      return [
        `场1-${i + 1} [${formatTimecode(s.start)}–${formatTimecode(s.end)} ${s.label}] 夜 外 ${place}`,
        `出场人物：${lead}（黑色风衣、银色耳机）`,
        `道具：旧随身听、微光车票`,
        `△ ${lead}在${place}停步，${lyric ? `呼应歌词「${lyric}」，` : ''}${s.energy === 'high' ? '在爆发重拍瞬间转身奔跑，光影随之炸裂切换' : '随节拍缓慢抬头望向远处灯火'}。${transition}。`,
      ].join('\n')
    })
    const body = scenes.join('\n\n') + (note ? `\n\n【改稿提示】${note}` : '')
    episodes[index] = { ...episodes[index], body }
    return { episodes }
  }
  const limit = Math.max(3, Math.min(p.shotLength, 8))
  const total = Math.max(3, Math.round(plan.duration))
  const shots: Shot[] = []
  let elapsed = 0
  while (elapsed < total) {
    const remaining = total - elapsed
    const sec = remaining <= limit ? Math.max(3, remaining) : remaining < limit + 3 ? Math.floor(remaining / 2) : limit
    const info = shotAudioCueInfo(plan, elapsed, sec)
    const sectionIdx = Math.max(
      0,
      plan.sections.findIndex((s) => s === info.section),
    )
    const scene = places[sectionIdx % places.length]
    const hit = info.hits[0]
    const high = info.section?.energy === 'high'
    const transition = high ? '踩重拍硬切接下镜' : elapsed === 0 ? '黑场随节拍渐入' : '动作匹配顺滑切镜'
    const beatCue = hit
      ? `${hit.offset} 秒踩${hit.kind === 'drop' ? '爆发重拍' : '节拍重音'}触发核心动作`
      : `按 ${plan.bpm} BPM 保持稳定推镜律动`
    shots.push({
      id: crypto.randomUUID(),
      scene,
      characters: [lead],
      camera: high ? '中近景 · 快速前推' : '中景 · 缓慢横移',
      description: `${lead}在${scene}${info.lyrics[0] ? `呼应「${info.lyrics[0]}」` : ''}随节拍完成转身与视线落点，画面呈现${p.style.name}光影层次。`,
      expectation: `${beatCue}，镜尾留出运动方向以便「${transition}」。`,
      transition,
      beatCue,
      ...(hit && hit.offset > 0 && hit.offset < sec
        ? { cues: [{ kind: hit.kind === 'drop' ? 'impact' : 'turn', start: hit.offset, source: 'plan' as const }] }
        : {}),
      dialogue: '',
      seconds: sec,
    })
    elapsed += sec
    if (remaining <= limit) break
  }
  episodes[index] = { ...episodes[index], shots: classifyStoryboard(shots, episodes[index].shots) }
  return { episodes }
}

export function demoResult(p: Project, task: Task, index: number, instruction: string): Partial<Project> {
  const note = instruction.trim()
  if (task === 'analyze') return { assets: analyze(p.episodes) }
  if (p.audioPlan) return audioDemo(p, p.audioPlan, task, index, note)
  const simple = simpleScenesEnabled(p)
  const episodes = [...p.episodes]
  if (task === 'outline') {
    return {
      title: example(p, 0).title,
      episodes: episodes.map((episode, i) => {
        const { title, outline } = example(p, i).episode
        return { ...episode, title, outline: note ? `${outline}\n创作要求：${note}` : outline }
      }),
    }
  }
  if (task === 'body') {
    const current = episodes[index].body
    const body = current && (note || simple) ? current : example(p, index).episode.body
    const edit = note.match(/^(?:把|将)?(.+?)(?:改成|改为|替换为|换成)([^。]+)。?$/)
    const revised =
      edit && body.includes(edit[1])
        ? body.replaceAll(edit[1], () => edit[2])
        : note
          ? `${body}\n\n【改稿提示】${note}`
          : body
    episodes[index] = { ...episodes[index], body: revised }
  } else {
    episodes[index] = { ...episodes[index], shots: direct(episodes[index], p.shotLength, simple) }
  }
  return { episodes }
}
