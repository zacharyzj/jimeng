import type { Asset, Episode, Project, Shot, Task } from './types.ts'

// Offline writing is a worked example. Analysis and shot breakdown below operate
// on the actual script, including imported scripts that never used the example.
function example(p: Project, i: number) {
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
    ? `${lead}赶到${place}，在最后一刻抓住${partner}的手。`
    : last
      ? `${place}的钟停了。${lead}低头，脚下的石板裂开一条细缝，浑浊的水涌了上来。`
      : `${lead}从${clue}里读出一组数字。那是${place}的坐标，后面还有一行倒计时。只剩 ${180 - Math.floor((i * 180) / n)} 分钟。`
  const twist = last
    ? `两人离开后，地面塌陷。信纸浮出最后一行字，原来${partner}才是被派来救${lead}的人。`
    : first
      ? `雨水浸透信封，另一行署名隐约出现。那是${partner}的笔迹。`
      : `${partner}用手指轻轻擦过纸面，一幅${place}的地图浮出。两个人所在的位置被画上了红叉。`
  const outline = `${first ? opening : ''}${event}\n${twist}`
  const custom = p.episodes[i].outline.trim()
  const outfit = period ? '青色斗篷' : '黄色雨衣'
  const coat = period ? '墨色长袍' : '深蓝夹克'
  const arrival = `场${i + 1}-1 夜 内 ${origin}
出场人物：${lead}（${period ? '青布长衫' : '白衬衫'}）
△ 雨点敲打窗棂。桌角的灯突然暗了，一封信从门缝下滑进来。
△ ${lead}蹲下身，把马尾拨到肩后，拂开信封上的水珠。收件人和寄件人是同一个名字。
${lead}（低声）：是我的字……日期怎么会在十年后？
△ 她将信纸举到灯下，指尖捏出一道折痕。
${lead}（念）：${warning}
△ 远处钟声骤响。她一把抓起${outfit}，冲向门外。\n\n`
  const goodbye = coastal
    ? `△ 渡轮的汽笛远去。信纸背面，一行新字在晨光里慢慢显出来。\n${lead}（画外音）：你把他留下了。十年后的今天，我终于又能自己走到海边了。`
    : `△ 信纸背面缓缓浮出最后一句话。\n${partner}（画外音）：十年前来不及告诉你。今天，换我来接你。`
  const body =
    (first ? arrival : '') +
    `场${i + 1}-${first ? 2 : 1} 晨 外 ${place}
出场人物：${lead}（${outfit}）、${partner}（${coat}）
△ 风卷着细雨，路面映着微弱的晨光。${partner}背对来路，抬脚跨过一道积水。
△ ${custom && custom !== outline ? custom : event}
${lead}（喘息）：${first ? '等一下！你看这封信。' : last ? '你听见了没有？这下面好像有水声。' : '这些数字，到底是什么意思？'}
△ ${partner}回头，目光在她被冻得发白的手上停了一瞬。
${partner}：${last ? '别站在那里。往我这边走，快！' : '把信给我。再晚就来不及了。'}
△ ${last ? '他拉她后退两步。一声闷响盖过了钟声，刚刚站过的地面轰然塌陷。' : twist}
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

function direct(episode: Episode, limit: number) {
  const shots: Shot[] = []
  for (const scene of breakdown(episode)) {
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
  return shots
}

export function demoResult(p: Project, task: Task, index: number, instruction: string): Partial<Project> {
  const note = instruction.trim()
  if (task === 'analyze') return { assets: analyze(p.episodes) }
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
    const body = current && note ? current : example(p, index).episode.body
    const edit = note.match(/^(?:把|将)?(.+?)(?:改成|改为|替换为|换成)([^。]+)。?$/)
    const revised =
      edit && body.includes(edit[1])
        ? body.replaceAll(edit[1], () => edit[2])
        : note
          ? `${body}\n\n【改稿提示】${note}`
          : body
    episodes[index] = { ...episodes[index], body: revised }
  } else {
    episodes[index] = { ...episodes[index], shots: direct(episodes[index], p.shotLength) }
  }
  return { episodes }
}
