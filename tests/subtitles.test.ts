import assert from 'node:assert/strict'
import test from 'node:test'
import { cueAt, episodeSrt, subtitleCues, subtitleFor } from '../src/subtitles.ts'
import type { Episode, Shot } from '../src/types.ts'

const shot: Shot = {
  id: '1',
  scene: '码头',
  description: '林晚起身。',
  camera: '特写',
  characters: ['林晚'],
  dialogue: '林晚（低声）：是你吗？\n△ 她起身。\n音效：船笛。',
  seconds: 3,
}

test('字幕优先使用实际配音，默认不显示占位、音效、动作说明或说话人前缀', () => {
  assert.equal(subtitleFor(shot).text, '是你吗？')
  for (const dialogue of [
    '无',
    '无对白。',
    '（沉默）',
    '△ 她笑了',
    '动作说明：她起身。',
    '【音效】雨声',
    '旁白：无',
    '',
  ]) {
    assert.equal(subtitleFor({ ...shot, dialogue }).text, '')
  }
  const dubbed = {
    ...shot,
    dubbing: { voice: 'Vivian', text: '你来了。', audio: new Blob(), narration: false },
  }
  assert.equal(subtitleFor(dubbed).text, '你来了。')
  const settings = { enabled: true, shots: { '1': { text: '' } } }
  assert.equal(subtitleFor(dubbed, settings).text, '')
  assert.deepEqual(subtitleCues(dubbed, settings), [])
})

test('双语标注只进字幕，分页时原文与译文同行显示，编辑优先', () => {
  const en = "Let's go! I'm giving Buddy the best Christmas surprise ever!"
  const zh = '出发！今天一定给Buddy一个最完美的圣诞惊喜！'
  const dubbed = { ...shot, dialogue: '橘猫（兴奋，英文配音）：' + en + '【中文字幕：' + zh + '】' }
  assert.equal(subtitleFor(dubbed).text, en)
  const pages = subtitleCues(dubbed)
  assert.ok(pages.length > 1)
  assert.equal(pages.map((c) => c.text.split('\n')[0]).join(' '), en)
  assert.equal(pages.map((c) => c.text.split('\n')[1]).join(''), zh)
  assert.equal(pages.at(-1)?.end, shot.seconds)
  assert.deepEqual(subtitleCues(dubbed, { enabled: true, shots: { '1': { text: 'Already edited.' } } }), [
    { text: 'Already edited.', start: 0, end: 3 },
  ])
})

test('字幕最多双行，长句顺序分页，时间窗外不显示', () => {
  const text = '这是很长的一句对白。'.repeat(8)
  const cues = subtitleCues(shot, { enabled: true, shots: { '1': { text, start: 0.4, end: 2.6 } } })
  assert.ok(cues.length > 1)
  assert.ok(cues.every((cue) => cue.text.split('\n').length <= 2))
  assert.equal(cues.map((cue) => cue.text.replaceAll('\n', '')).join(''), text)
  assert.equal(cueAt(cues, 0.399), '')
  assert.equal(cueAt(cues, 0.4), cues[0].text)
  assert.equal(cueAt(cues, 2.6), '')
})

test('英文字幕按单词换行，保留缩写、连字符和时间，过滤英文动作及无对白标记', () => {
  const words = "Don't forget Mary-Jane's letter. We'll leave at 10:30 and meet you at the station."
  const spoken = { ...shot, dialogue: 'O’Neill (quietly): ' + words + '\nAction: He walks.\nNo dialogue.' }
  assert.equal(subtitleFor(spoken).text, words)
  assert.equal(subtitleFor({ ...shot, dialogue: 'We leave at 10:30.' }).text, 'We leave at 10:30.')
  const cues = subtitleCues(spoken)
  const rows = cues.flatMap((cue) => cue.text.split('\n'))
  assert.ok(cues.length > 1)
  assert.ok(rows.every((row) => row.length <= 32))
  assert.equal(rows.join(' '), words)
  const mixed = subtitleCues({ ...shot, dialogue: '我们约好明早出发，remember the letter.' })
  assert.ok(mixed.some((cue) => cue.text.includes('remember')))
})

test('SRT 依剪辑顺序计入无对白镜头时长，字幕和起止跟随镜头 ID，关闭烧录仍可单独下载', () => {
  const episode: Episode = {
    title: '',
    body: '',
    outline: '',
    shots: [{ ...shot, id: '2', seconds: 59, dialogue: '无' }, shot],
    subtitles: { enabled: false, shots: { '1': { text: '是我', start: 0.025, end: 1.35 } } },
  }
  assert.equal(episodeSrt(episode), '1\r\n00:00:59,025 --> 00:01:00,350\r\n是我')
  episode.shots.reverse()
  assert.equal(episodeSrt(episode), '1\r\n00:00:00,025 --> 00:00:01,350\r\n是我')
})
