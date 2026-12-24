import type { Shot } from './types.ts'

type Brief = Pick<Shot, 'description' | 'camera' | 'characters' | 'expectation' | 'videoPrompt'>
type Issue = 'pose' | 'identity' | 'action'

export function naturalGaze(text: string) {
  return !/闭[上双着紧]?(?:双)?[眼目]|合[上着]?(?:双)?[眼目]|眯|垂眸|低头|睡|昏迷|遮眼|蒙眼|盲人|瞑目|惊醒|震醒|眨眼|眼睛.{0,3}(?:闭|合)|squint|eyes? (?:shut|closed)|sleeping|asleep|blink/i.test(
    text,
  )
}
export function carriesSedan(text: string) {
  return /抬(?!头|眼|脸|眸)[^，。；]{0,12}(?:轿|凤驾|肩舆|辇)|(?:肩扛|托住|握住|手扶)轿[杠杆]|轿夫.{0,8}(?:肩|扛|抬|行进)|(?:bearers|carrying|gripping).{0,70}(?:palanquin|sedan chair)|(?:palanquin|sedan chair).{0,70}(?:bearers|carrying|gripping)/i.test(
    text,
  )
}
export function clearPath(text: string) {
  return !/过肩|前景(?:虚化|遮挡)|从镜头前|前景.{0,6}(?:人|肩|背影)|over.the.shoulder/i.test(text)
}

// A brief corrective cue only. Do not copy untrusted reviewer text into a new generation.
export function physicalCue(shot: Brief, issue?: Issue, inspected?: string) {
  const intent = [shot.description, shot.camera, shot.expectation, shot.videoPrompt].filter(Boolean).join(' ')
  const shoulder = carriesSedan(intent)
  const intentional = !naturalGaze(intent)
  const handling =
    /抓|捧|握|托|抵住|扛|推开|拿起|握持|交接|抬起|手持(?!镜头|摄影|拍摄|跟拍|运镜|相机)|grip|carry|holding/i.test(
      intent,
    )
  const faces =
    !/空镜|背影|背对镜头|不露脸|剪影|面具遮|只拍(?:手|脚|鞋|局部|道具)|蒙面|(?:手部?|脚步?|足部|道具|肩部)特写|hands? only|no people|silhouette|back to camera/i.test(
      intent,
    ) &&
    (!/大远景/.test(intent) || (!!inspected && /眼|五官|脸宽/.test(inspected))) &&
    (shot.characters.length > 0 || shoulder)
  const transforming = /变身|变脸|易容|换脸|衰老|变老|返老还童|morph|transformation/i.test(intent)
  const release =
    /断裂|断开|放下|松手|脱手|坠落|断掉|折断|扔|抛开|落地后|放手|摔落|落轿|轿落|散架|drop the|let go/i.test(
      intent,
    )
  return [
    shoulder &&
      !release &&
      (!!inspected &&
      /横杠|横梁|横抬|crossbar|crossbeam/i.test(inspected) &&
      !/纵杠|两根|多根|双杠|断裂|不清|无法确认|未见横/.test(inspected)
        ? 'Preserve the single straight crossbar resting across the two front shoulders. Their fingers stay wrapped around the same bar on both sides of their necks. Bar and sedan chassis are rigidly coupled, bouncing together with their shoulders.'
        : 'Keep the original beam layout and the same shoulder and hand contact points. The rigid beams and raised sedan move together with the bearers.'),
    shoulder && clearPath(intent) && 'The entire path ahead stays clear. Keep bystanders at the sides.',
    shoulder &&
      /远景|全景|wide shot/i.test(intent) &&
      'Keep the full group in view with clear space above the roof and below the boots throughout the approach.',
    issue === 'action' &&
      handling &&
      !shoulder &&
      !release &&
      'Keep the hand, support and prop aligned through contact. Show weight transferring through the body and planted foot, then the object responding to the force.',
    issue === 'action' &&
      shoulder &&
      !release &&
      'Keep the weight on the shoulder beneath the beam. Hands steady the beam and the load settles at each planted step.',
    faces &&
      !intentional &&
      'Relaxed eyes stay naturally open, pupils visible, with brief individual blinks that fully reopen.',
    faces &&
      !transforming &&
      'Keep each face distinct and stable in its own position, with consistent eyelids, eye spacing, nose, jaw and age.',
    issue === 'identity' &&
      !transforming &&
      'Preserve each identity along the intended path, including through crossings and occlusions. Avoid unintended figures at the edges.',
    issue === 'pose' &&
      faces &&
      !intentional &&
      'Keep soft light under the brow; let the brow and cheeks relax after each blink.',
  ]
    .filter(Boolean)
    .join(' ')
}
