import test from 'node:test'
import assert from 'node:assert/strict'
import type { Project } from '../src/types.ts'
import {
  assetsForShot,
  buildPrompt,
  imagePrompt,
  importScript,
  parseResult,
  videoPrompt,
} from '../src/skills.ts'
import { demoResult } from '../src/demo.ts'
import {
  episodeTargetSeconds,
  formatEpisodeMinutes,
  parseEpisodeMinutes,
  scriptText,
} from '../src/project.ts'
import { chatPrompt } from '../src/chat.ts'
import { inspirationPrompt, offlineInspiration } from '../src/inspiration.ts'
import { readReference, readScript } from '../src/importFiles.ts'

function project(): Project {
  return {
    id: '1',
    title: '草稿',
    updated: 0,
    prompt: '都市悬疑《潮汐来信》。女主林晚是邮递员，她收到一封信，明天不要让陈屿登船。',
    audience: '都市青年',
    ratio: '9:16',
    style: { name: '写实', prompt: '低饱和胶片色彩', image: 'cover.jpg' },
    references: [
      { name: '故事.txt', type: 'text', data: '雨夜收到未来的信' },
      { name: '参考.jpg', type: 'image', data: 'IMAGE_BYTES' },
    ],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    memory: '全剧不出现汽车',
    memoryEnabled: true,
    versions: [],
    messages: [],
    assets: [],
    portrait: '特写 + 三视图',
    shotLength: 8,
    episodes: Array.from({ length: 2 }, () => ({ title: '', outline: '', body: '', shots: [] })),
  }
}

test('导入中文、英文及 Markdown 分集标题，保留前言和无标题正文', () => {
  const episodes = importScript('人物小传\r\n## 第一集：来信\r\n正文\n【第 ２ 集】\n离开\nEP.03 Last\n再见')
  assert.deepEqual(
    episodes.map((e) => e.title),
    ['来信', '未命名', 'Last'],
  )
  assert.deepEqual(
    episodes.map((e) => e.body),
    ['人物小传\n\n正文', '离开', '再见'],
  )
  assert.equal(importScript('他走进第一集的布景。')[0].body, '他走进第一集的布景。')
  assert.throws(() => importScript(' \n'), /剧本正文/)
})

test('导入 TXT / Markdown 兼容 Windows 编码，限制大小和文本长度', async () => {
  const text = new File([new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])], '文档.TXT')
  assert.equal(await readScript(text), '中文')
  const md = new File(['台词\r\n旁白'], '脚本.markdown')
  assert.deepEqual(await readReference(md), { type: 'text', name: md.name, data: '台词\n旁白' })
  await assert.rejects(readScript(new File(['字'.repeat(1_000_001)], '长篇.md')), /100 万字/)
  await assert.rejects(readReference(new File([new Uint8Array(20 * 1024 * 1024 + 1)], '参考.mov')), /20 MB/)
})

test('重新导入导出的 Markdown 剧本，保留大纲、正文和未写完的集', () => {
  const p = project()
  p.episodes[0] = { title: '第一封信', outline: '来信', body: '林晚：你看。', shots: [] }
  p.episodes[1] = { title: '尾声', outline: '回信', body: '', shots: [] }
  assert.deepEqual(importScript(scriptText(p)), p.episodes)
})

test('编剧接收参考文本、项目设定、改稿要求及前集正文，不拼接图片数据', () => {
  const p = project()
  p.episodes[0].body = '小镇停电'
  p.episodes[1].outline = '来电后门外有人'
  const prompt = buildPrompt(p, 'body', 1, '加强冲突')
  for (const item of [
    p.audience,
    p.memory,
    p.ratio,
    p.style.prompt,
    p.episodes[0].body,
    p.episodes[1].outline,
    '雨夜收到未来的信',
    '加强冲突',
    '"指定集":2',
  ]) {
    assert.ok(prompt.includes(item), item)
  }
  assert.ok(!prompt.includes('IMAGE_BYTES'))
  p.memoryEnabled = false
  assert.ok(!buildPrompt(p, 'analyze', 0, '').includes(p.memory))
})

test('解析围栏 JSON，只写入目标内容并保留旧稿，错误响应不会部分落地', () => {
  const p = project()
  p.episodes[0].body = '保留原文'
  const raw = JSON.stringify({
    title: '密信',
    memory: '不应覆盖',
    episodes: [
      { title: '甲', outline: '相遇', body: '注入内容' },
      { title: '乙', outline: '离别' },
    ],
  })
  const patch = parseResult(p, 'outline', 0, '\x60\x60\x60json\n' + raw + '\n\x60\x60\x60')
  assert.equal(patch.title, '密信')
  assert.equal(patch.episodes![0].body, '保留原文')
  assert.equal(patch.memory, undefined)
  const result = parseResult(p, 'body', 1, '{"body":"新的正文"}')
  assert.equal(result.episodes![0], p.episodes[0])
  assert.equal(result.episodes![1].body, '新的正文')
  assert.equal(p.episodes[1].body, '')
  assert.throws(() => parseResult(p, 'outline', 0, '{"episodes":[{}]}'), /实际收到/)
  assert.throws(() => parseResult(p, 'body', 1, '{"body":"未写完'), /JSON/)
  assert.throws(() => parseResult(p, 'body', 1, '{"body":"  "}'), /正文/)
})

test('模型不能指定媒体地址或本地 ID，拒绝无效出场集数和越界镜头时长', () => {
  const p = project()
  const asset = {
    id: 'unsafe',
    kind: 'scene',
    name: '屋内',
    description: '白墙',
    image: 'unsafe',
    episodes: [2, 1, 1],
  }
  const a = parseResult(p, 'analyze', 0, JSON.stringify({ assets: [asset] })).assets![0]
  assert.notEqual(a.id, asset.id)
  assert.equal(a.image, undefined)
  assert.deepEqual(a.episodes, [1, 2])
  asset.episodes = [3]
  assert.throws(() => parseResult(p, 'analyze', 0, JSON.stringify({ assets: [asset] })), /集数/)
  const shot = {
    scene: '屋内',
    description: '雨光',
    camera: '全景',
    characters: [],
    seconds: 8,
    video: 'unsafe',
  }
  const s = parseResult(p, 'shots', 1, JSON.stringify({ shots: [shot] })).episodes![1].shots[0]
  assert.equal(s.video, undefined)
  shot.seconds = 9
  assert.throws(() => parseResult(p, 'shots', 1, JSON.stringify({ shots: [shot] })), /时长/)
})

test('离线分析按地点和服饰拆分造型、合并跨集资产，分镜保留对白且不触发媒体生成', () => {
  const p = project()
  p.episodes = importScript(`第一集 寒夜
场1-1
夜 外 旧桥
出场人物：阿梨（红色斗篷）、江川
道具：木盒
△ 雪落在两个人的肩膀上。
阿梨（压低声音）：小心脚下！
场1-2 日 内 书房
出场人物：阿梨（白色衬衫）
△ 阿梨把钥匙递给站在门口的江川。
江川：多谢。
第二集 新雪
【场景一：旧桥】
出场人物：阿梨（红色斗篷）
△ 窗外又下起雪。`)
  p.assets = demoResult(p, 'analyze', 0, '').assets!
  const costumes = p.assets.filter((a) => a.name === '阿梨')
  assert.deepEqual(
    costumes.map((a) => a.variant),
    ['红色斗篷', '白色衬衫'],
  )
  assert.deepEqual(costumes[0].episodes, [1, 2])
  assert.deepEqual(
    p.assets.filter((a) => a.kind === 'scene').map((a) => a.name),
    ['旧桥', '书房'],
  )
  assert.deepEqual(
    p.assets.filter((a) => a.kind === 'prop').map((a) => a.name),
    ['木盒', '钥匙'],
  )
  assert.ok(p.assets.every((a) => !a.image))
  p.episodes = demoResult(p, 'shots', 0, '').episodes!
  assert.equal(p.episodes[1].shots.length, 0)
  const shots = p.episodes[0].shots
  assert.ok(shots.every((s) => s.seconds > 0 && s.seconds <= p.shotLength && !s.video))
  assert.deepEqual(shots.map((s) => s.dialogue).filter(Boolean), [
    '阿梨（压低声音）：小心脚下！',
    '江川：多谢。',
  ])
  assert.ok(imagePrompt(p, costumes[0]).includes('三视图'))
  const video = videoPrompt(p, shots[1])
  for (const item of ['旧桥', '小心脚下', '红色斗篷', p.ratio, p.memory]) assert.ok(video.includes(item))
})

test('离线演示按集生成并吸收大纲编辑，停止在用户选择的步骤', () => {
  const p = project()
  Object.assign(p, demoResult(p, 'outline', 0, ''))
  assert.equal(p.title, '潮汐来信')
  assert.ok(p.episodes.every((e) => e.outline && !e.body))
  p.episodes[0].outline = '林晚先把信装进口袋。'
  Object.assign(p, demoResult(p, 'body', 0, ''))
  assert.match(p.episodes[0].body, /林晚先把信装进口袋/)
  assert.equal(p.episodes[1].body, '')
  assert.deepEqual(p.assets, [])
})

test('单集故事包含完整结尾，镜头按场景匹配人物造型并纳入全剧道具', () => {
  const p = project()
  p.episodes.length = 1
  for (const task of ['outline', 'body', 'analyze', 'shots'] as const)
    Object.assign(p, demoResult(p, task, 0, ''))
  const e = p.episodes[0]
  assert.match(e.body, /十年后的今天/)
  assert.deepEqual([...new Set(e.shots.map((s) => s.scene))], ['海湾邮局', '渡轮码头'])
  assert.equal(p.assets.filter((a) => a.kind === 'character').length, 3)
  const shot = e.shots.find((s) => s.scene === '渡轮码头' && s.characters.includes('林晚'))!
  const look = () =>
    assetsForShot(p, shot)
      .filter((a) => a.name === '林晚')
      .map((a) => a.variant)
  assert.deepEqual(look(), ['黄色雨衣'])
  p.assets.push({ id: 'key', name: '旧钥匙', kind: 'prop', description: '铁制', episodes: [], variant: '' })
  shot.description = '林晚换上白衬衫，从衣袋里摸出旧钥匙。'
  assert.deepEqual(look(), ['白衬衫'])
  assert.ok(assetsForShot(p, shot).some((a) => a.id === 'key'))
  const updated = demoResult(p, 'body', 0, '把黄色雨衣改成蓝色雨衣').episodes![0]
  assert.equal(updated.body, e.body.replaceAll('黄色雨衣', '蓝色雨衣'))
})

test('每集目标时长校验边界并将时长约束传入大纲、正文、分镜、对话与灵感提示词', () => {
  assert.equal(parseEpisodeMinutes(''), undefined)
  assert.equal(parseEpisodeMinutes('  '), undefined)
  assert.equal(parseEpisodeMinutes('0.5'), 0.5)
  assert.equal(parseEpisodeMinutes('3'), 3)
  assert.equal(parseEpisodeMinutes('1.5'), 1.5)
  assert.equal(parseEpisodeMinutes('30'), 30)
  assert.equal(parseEpisodeMinutes('0.4'), null)
  assert.equal(parseEpisodeMinutes('30.5'), null)
  assert.equal(parseEpisodeMinutes('3.15'), null)
  assert.equal(parseEpisodeMinutes('abc'), null)
  assert.equal(episodeTargetSeconds(3), 180)
  assert.equal(episodeTargetSeconds(undefined), undefined)
  assert.equal(formatEpisodeMinutes(3), '3 分钟')

  const p = project()
  assert.ok(!buildPrompt(p, 'outline', 0, '').includes('每集目标时长'))
  p.episodeMinutes = 3
  p.episodes[0] = {
    title: '初访',
    outline: '夜班进入 404 号柜',
    body: '场1-1 夜 内 招领处',
    shots: [
      {
        id: 's1',
        scene: '招领处',
        characters: [],
        camera: '中景',
        description: '柜台微光',
        dialogue: '',
        seconds: 5,
      },
    ],
  }
  const outlinePrompt = buildPrompt(p, 'outline', 0, '')
  const bodyPrompt = buildPrompt(p, 'body', 0, '')
  const shotsPrompt = buildPrompt(p, 'shots', 0, '')
  assert.match(outlinePrompt, /每集目标时长约 3 分钟（约 180 秒）/)
  assert.match(bodyPrompt, /本集目标成片时长约 3 分钟（约 180 秒）/)
  assert.match(shotsPrompt, /153 至 207 秒/)
  assert.ok(shotsPrompt.includes('"每集目标秒数":180'))

  const writerChat = chatPrompt(p, { kind: 'script', scope: 1, focus: 1, outline: false }, '检查节奏')
  assert.match(writerChat, /每集目标时长约 3 分钟（约 180 秒）/)
  const shotChat = chatPrompt(p, { kind: 'shots', episode: 1 }, '调整时长')
  assert.match(shotChat, /目标总时长约 3 分钟（约 180 秒），当前合计 5 秒/)
  assert.ok(shotChat.includes('"targetSeconds":180'))

  const brief = {
    style: p.style,
    audience: p.audience,
    count: 10,
    ratio: '9:16',
    episodeMinutes: 3,
  }
  assert.match(inspirationPrompt(brief), /10 集，画面比例：9:16，每集目标时长：约 3 分钟/)
  assert.match(offlineInspiration(brief), /10 集（每集约 3 分钟） 9:16/)
})
