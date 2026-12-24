import { parseDialogue } from './voiceTurns.ts'
import type { Shot } from './types.ts'

// A shot's start pose, its actual movement and what a reviewer should be
// able to see are different. Keep them in step across all three prompts.
const beats = {
  thought: {
    start: '用角色眼神和姿态传达内心反应，嘴部自然放松。',
    move: '内心台词只作画外音。以眼神转移、停顿和表情变化表演，不做跟读口型。',
    check: '确认心声仍在台词中，角色没有跟着独白张嘴说话。',
  },
  shortCall: {
    start: '保留发声前的反应，起始嘴部自然闭合。',
    move: '抬头只叫一声，在叫声起止之间张嘴一次，尾音收口，之后只用姿态反应。',
    check: '只见一次发声动作，核对起音与张嘴、尾音与闭嘴，避免额外说话或反复吠叫。',
  },
  gallop: {
    start: '侧面或斜侧全身，四肢轮廓分开，前蹄一高一低准备着地，后肢刚蹬离，蹄下留出地面参照。',
    move: '四足疾驰按真实步态连续循环。前蹄先后触地承重，后肢收至腹下再向后蹬地，身体腾空。接地蹄相对地面固定，肩胯起伏，缰绳牵引方向连贯。',
    check: '按时间顺序追踪四蹄的触地、承重、蹬离、腾空。核查滑蹄、腿数变化、同侧肢体粘连及背景替跑。',
  },
  snap: {
    start: '断点居中，绳索连续完整，起初不要留空隙。',
    move: '两端受力拉紧，断点逐渐拉长变细，外层纤维先后绷开，最后一束崩断后两端立即向相反方向回弹。',
    check: '先见绳径收细和纤维断裂，再见分离和反向回弹。断裂瞬间对齐脆响，不能开场就断。',
  },
  roll: {
    start: '侧向较宽景别，从失去平衡开始，留出下坡空间，头脚和地面清晰可见。',
    move: '重心越过支撑点，肩背先着地，随惯性头脚交替翻过，按指定圈数连续滚动，每次接触带起碎屑，最后减速陷入落点。保持相机地平线稳定。',
    check: '以头、背、脚的朝向逐圈计数，确认下坡位移、接地和最后落点，避免只摆动四肢或转动镜头。',
  },
  stuck: {
    start: '卡点和支撑点都入画，双侧留出肩膀扭动空间。',
    move: '卡住的部位保持受限，双侧轮流发力，肩胯反向扭动，手臂交替撑起、压下，身体回弹，道具保持刚性。',
    check: '检查支撑点、肩胯扭转与受阻回弹。单纯眨眼、张嘴或推镜不算挣扎。',
  },
  impact: {
    start: '主体尚未落地，落点和主体下方的离地间隙清晰可见。',
    move: '加速下坠，触地一瞬压实反弹，附近物体或灰尘随冲击短促震动、迅速衰减，随后恢复稳定。',
    check: '标出首次接触帧，核对重击声和现场反馈的时刻，排除提前震动、持续抖动及凭空复制道具。',
  },
  wake: {
    start: '从闭眼熟睡、身体贴着支撑面的姿势开始。不能一开场就已经坐起。',
    move: '受惊后先突然睁眼，耳朵或头部弹起，前肢迅速撑地带动躯干坐起，视线转向声源，之后才发声。',
    check: '对照前镜触发声，检查睡态、睁眼、撑起、朝向声源四个阶段，不能直接切到坐姿。',
  },
}
export function actionBeats(
  shot: Pick<Shot, 'description' | 'videoPrompt' | 'characters'> & Partial<Pick<Shot, 'dialogue'>>,
  instruction = '',
) {
  const text = [shot.videoPrompt?.trim() || shot.description, instruction]
    .join(' ')
    .replace(
      /(?:不要|避免|禁止|不用|没有|不再|取消|切勿)(?:再)?(?:慢跑|伸腿|翻滚|崩断|断裂|挣扎|扭动|惊醒|震醒)/g,
      '',
    )

  const cast = shot.characters.join(' ') + ' ' + text
  const selected: (keyof typeof beats)[] = []
  if (
    /驯鹿|麋鹿|马匹|骏马|四蹄|reindeer|horse|hooves/i.test(cast) &&
    /跑|飞奔|狂奔|疾驰|冲出|追赶|gallop|sprint|bolt/i.test(text) &&
    !/停下|不再奔跑|停止奔跑|(?:不要|禁止|没有)(?:再)?(?:奔跑|狂奔|疾驰)|站立不动|慢跑|stand still/i.test(
      text,
    )
  )
    selected.push('gallop')
  if (
    /绳|缆|\brope\b|\bcord\b/i.test(text) &&
    /崩断|绷断|拉断|断裂|应声断|snaps?\b|breaks?\b/i.test(text) &&
    !/已经断|已断|断绳|断裂后|断开的|snapped|broken rope/i.test(text)
  )
    selected.push('snap')
  if (/翻滚|滚了?.{0,4}圈|滚下坡|滚成.{0,5}雪球|somersault|tumbles? head/i.test(text)) selected.push('roll')
  if (/卡住|卡在|挤在|卡死|wedged|stuck/i.test(text) && /扭|挣扎|挣脱|撑|twist|wrestl|wriggl/i.test(text))
    selected.push('stuck')
  if (
    /重重.{0,5}(?:摔|落|砸|撞)|轰然落地|猛砸|坠地|摔到地上|砸在地上|hard impact|lands? hard|slams? (?:down|into)|smack onto/i.test(
      text,
    )
  )
    selected.push('impact')
  if (/惊醒|震醒|吓醒|惊得.{0,4}弹起|猛然惊坐|startled awake|bolts? upright/i.test(text))
    selected.push('wake')
  if (shot.dialogue?.trim()) {
    const lines = parseDialogue(shot.dialogue, shot.characters)
    if (lines.length && lines.every((l) => l.offscreen) && /内心|心声|心理活动/.test(shot.dialogue))
      selected.push('thought')
    if (
      lines.length === 1 &&
      !lines[0].offscreen &&
      /^(?:嗷呜+|啊呜+|awoo+)[！!.。…~～]*$/i.test(lines[0].text)
    )
      selected.push('shortCall')
  }
  return selected.map((kind) => ({ kind, ...beats[kind] }))
}
export function beatPrompt(shot: Shot, stage: 'start' | 'move' | 'check', instruction = '') {
  return actionBeats(shot, instruction)
    .map((b) => b[stage])
    .join('')
}
