import test from 'node:test'
import assert from 'node:assert/strict'
import { chatPrompt, decide, parseChat, threadKey } from '../src/chat.ts'
import { emptyEpisode, makeProject, presets, restore } from '../src/project.ts'
import type { Project, WriterTarget } from '../src/types.ts'

const all: WriterTarget = { kind: 'script', scope: 'all', focus: 1, outline: false }
const current: WriterTarget = { ...all, scope: 1 }
function create() {
  const p = makeProject({
    title: '月台',
    episodes: Array.from({ length: 12 }, (_, i) => ({
      ...emptyEpisode(),
      body: '旅人下车。第' + (i + 1) + '张票。旅行结束。',
      title: '标题' + (i + 1),
    })),
    style: { ...presets[1], image: '私人风格图' },
    ratio: '9:16',
    audience: '观众',
    prompt: '故事构想',
    agents: { writer: 'codex', analyst: 'demo', director: 'demo' },
    references: [{ name: '原始附件', type: 'text', data: '私有资料' }],
  })
  p.memory = '煤油灯'
  p.assets.push({
    id: 'a',
    kind: 'prop',
    description: '未发送的描述',
    name: '车票',
    variant: '',
    episodes: [1],
    image: '图片内容',
  })
  p.messages.push({ role: 'assistant', text: '生成视频失败的日志' })
  return p
}
const edit = { episode: 1, field: 'body', before: '旅人下车。', after: '旅人走向出口。' }
function conversation(p: Project, edits: unknown[], id = 0) {
  const { text, changes } = parseChat(p, all, JSON.stringify({ reply: '审阅建议' + id, edits }))
  p.messages.push(
    { role: 'user', text: '用户问题' + id, thread: threadKey(all) },
    {
      role: 'assistant',
      text,
      thread: threadKey(all),
      chat: { provider: 'codex', target: all, label: '全剧', changes },
    },
  )
  return p.messages.length - 1
}

test('全剧按集发送，切换范围隔离对话，跳过未启用记忆和媒体', () => {
  const p = create()
  for (let i = 0; i < 8; i++) conversation(p, i === 7 ? [edit] : [], i)
  const prompt = chatPrompt(p, all, '照刚才那句再调整一下。')
  assert.deepEqual(
    p.episodes.filter((e) => prompt.includes(e.body)),
    [p.episodes[0]],
  )
  for (const s of [
    '用户问题0',
    '私有资料',
    '原始附件',
    '私人风格图',
    '生成视频失败的日志',
    '图片内容',
    '未发送的描述',
  ])
    assert.ok(!prompt.includes(s))
  for (const s of ['审阅建议7', '用户问题5', '煤油灯', edit.after, '待确认']) assert.ok(prompt.includes(s))
  p.memoryEnabled = false
  const scoped = chatPrompt(p, current, '再看一下')
  assert.match(scoped, /第1张票/)
  assert.doesNotMatch(scoped, /第2张票|第12张票|用户问题|审阅建议|煤油灯/)
})

test('仅咨询不写回。同集修改可分批采纳，记录原稿、修改和决定，保留其他字段', () => {
  const p = create()
  const { changes } = parseChat(p, all, '以下是建议\n{"reply":"适当加速","edits":[]}')
  assert.equal(changes.length, 0)
  assert.deepEqual(parseChat(p, all, '建议给伏笔留出空间。'), { text: '建议给伏笔留出空间。', changes: [] })
  const i = conversation(p, [
    { ...edit, before: '旅行结束。', after: '夜幕降临。' },
    edit,
    { episode: 1, field: 'title', before: '标题1', after: '出站' },
    { episode: 1, field: 'outline', before: '', after: '他到达了终点。' },
  ])
  const original = p.episodes[0].body
  assert.equal(p.episodes[0].body, original)
  const next = decide(p, i, [0, 2], 'applied')
  assert.equal(next.episodes[0].body, '旅人走向出口。第1张票。夜幕降临。')
  assert.equal(next.episodes[0].outline, '他到达了终点。')
  assert.equal(next.episodes[11], p.episodes[11])
  assert.equal(next.episodes[0].shots, p.episodes[0].shots)
  assert.equal(next.stale, true)
  assert.equal(next.versions.length, p.versions.length + 1)
  assert.equal(restore(next, next.versions[1]).episodes[0].body, original)
  assert.throws(() => decide(next, i, [0], 'applied'))
  const discarded = decide(next, i, [1], 'discarded')
  assert.deepEqual(
    discarded.messages[i].chat?.changes.map((c) => c.decision),
    ['applied', 'discarded', 'applied'],
  )
  assert.equal(discarded.episodes, next.episodes)
  assert.match(chatPrompt(discarded, all, '继续'), /已忽略/)
})

test('拒绝越界、原文缺失、重叠、注入字段和不完整结果；手动改稿后不覆盖其他用户修改', () => {
  const p = create()
  const parse = (edits: unknown[]) => parseChat(p, current, JSON.stringify({ reply: '建议', edits }))
  for (const patch of [
    { episode: 2 },
    { episode: 0 },
    { field: 'shots' },
    { field: '__proto__' },
    { before: '' },
    { before: '不在剧本里的原句' },
    { after: 23 },
    { before: p.episodes[0].body, after: '' },
  ])
    assert.throws(() => parse([{ ...edit, ...patch }]))
  assert.throws(() => parse([edit, { ...edit, before: '旅人' }]), /重叠/)
  assert.throws(() => parseChat(p, current, '{"reply":'))
  assert.throws(() => conversation(p, [edit, { ...edit, episode: 2 }]), /超出本次范围/)
  const i = conversation(p, [edit, { episode: 1, field: 'title', before: '标题1', after: '出站' }])
  p.episodes[0].body = '保留手改'
  assert.throws(() => decide(p, i, [0, 1], 'applied'), /原稿已变动/)
  assert.equal(p.episodes[0].body, '保留手改')
  assert.equal(p.messages[i].chat?.changes[1].decision, undefined)
})

test('第12集保留完整原文，只接收本轮最近8集摘要和本集旧答复，截断的回复不可记作完成', () => {
  const p = create()
  const questionIndex = p.messages.length
  p.messages.push({ role: 'user', text: '全剧剧情审校' })
  const queue = { questionIndex, start: 1, end: 12, next: 12, outline: false }
  for (let i = 1; i < 12; i++) {
    p.messages.push({
      role: 'assistant',
      text: '上一集的长篇建议'.repeat(1000),
      chat: {
        target: { ...all, focus: i },
        label: '分集',
        provider: 'codex',
        changes: [],
        review: { questionIndex, summary: '伏笔' + i + '。' },
      },
    })
  }
  const t = { ...all, focus: 12 }
  const episode = p.episodes[11]
  episode.body = '正文第一行。' + '动作。'.repeat(6000) + '最后一行。'
  const prompt = chatPrompt(p, t, '全剧剧情审校', queue)
  assert.ok(prompt.includes(episode.body))
  assert.doesNotMatch(prompt, /上一集的长篇建议|伏笔3。|第11张票/)
  assert.match(prompt, /伏笔4。/)
  assert.match(prompt, /伏笔11。/)
  assert.throws(() => parseChat(p, t, '{"reply":"不完整', true))
  assert.throws(() => parseChat(p, t, '仅收到半段答复', true))
})
