import assert from 'node:assert/strict'
import test from 'node:test'
import { actionBeats, beatPrompt } from '../src/actionBeats.ts'
import { planAmbience } from '../src/ambience.ts'
import { voiceBounds } from '../src/directorReview.ts'
import { offscreen } from '../src/sound.ts'
import { parseDialogue } from '../src/voiceTurns.ts'
import type { Shot } from '../src/types.ts'
function shot(description: string): Shot {
  return {
    id: 't',
    scene: '雪地',
    description,
    characters: ['驯鹿'],
    camera: '跟拍',
    seconds: 4,
    dialogue: '',
  }
}
test('动作检查区分起始、运动和复核，尊重单镜重写', () => {
  const s = shot('驯鹿疾驰，四蹄刨雪')
  assert.match(beatPrompt(s, 'start'), /蹄/)
  assert.match(beatPrompt(s, 'move'), /后肢/)
  assert.match(beatPrompt(s, 'check'), /滑蹄/)
  assert.deepEqual(actionBeats({ ...s, videoPrompt: '停下望向镜头' }), [])
  assert.deepEqual(actionBeats(shot('不要奔跑')), [])
  assert.equal(beatPrompt(shot('断绳掉进雪里'), 'start'), '')
  assert.match(beatPrompt(shot('卡在洞口来回扭动'), 'move'), /肩胯/)
  assert.match(beatPrompt(shot('二哈被震醒'), 'start'), /熟睡/)
  assert.match(beatPrompt(shot('橘猫翻滚三圈'), 'check'), /计数/)
})
test('断裂、连续翻滚和触地声按分镜时刻，二次震动衰减', () => {
  const plan = (text: string) => planAmbience({ body: '', shots: [shot(text)] }, 0).events
  const rope = plan('麻绳逐渐变细，2.25 秒崩断。')
  assert.equal(rope.find((e) => e.kind === 'snap')?.time, 2.25)
  assert.ok(rope.some((e) => e.kind === 'creak' && e.time < 2.25))
  const impact = plan('重重摔在地毯上，0.42 秒触地，屋内一震。').filter((e) => e.kind === 'impact')
  assert.equal(impact[0].time, 0.42)
  assert.ok(impact[1].time > impact[0].time && impact[1].gain < impact[0].gain)
  assert.equal(plan('翻滚三圈落进雪里。').filter((e) => e.kind === 'impact').length, 3)
})
test('心理活动保留说话人和画外标记，单声嗷呜正常发声', () => {
  for (const note of ['内心旁白', '内心独白', '心理活动', '心声']) {
    const line = '二哈（' + note + '）：是他？'
    assert.equal(offscreen(line), true)
    assert.deepEqual(parseDialogue(line, ['二哈']), [{ name: '二哈', text: '是他？', offscreen: true }])
  }
  assert.equal(offscreen('二哈：嗷呜！'), false)
})
test('配音活动测量跳过前后静音及孤立噪点', () => {
  assert.equal(voiceBounds(new Float64Array([0, 0.1, 0, 0]), 0.01, 0.04), undefined)
  assert.deepEqual(voiceBounds(new Float64Array([0, 0, 0.2, 0.1, 0.001, 0, 0, 0.1, 0]), 0.01, 0.09), {
    start: 0.02,
    end: 0.05,
  })
})

test('导演区分一次短叫、心声与同镜可见对白', () => {
  const s = shot('二哈看着礼物')
  const dialogue = '二哈（内心旁白）：难道是他？'
  assert.match(beatPrompt({ ...s, dialogue }, 'move'), /不做跟读/)
  assert.doesNotMatch(beatPrompt({ ...s, dialogue: dialogue + '\n小鹿：等一下' }, 'move'), /不做跟读/)
  assert.match(beatPrompt({ ...s, dialogue: '二哈：Awoo!' }, 'check'), /一次/)
})
