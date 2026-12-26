import assert from 'node:assert/strict'
import test from 'node:test'
import {
  analyzeAudioSamples,
  audioPlanSummary,
  formatTimecode,
  parseLyrics,
  shotAudioCueInfo,
} from '../src/audioVideo.ts'
import { autoActions, projectView, summary } from '../src/automationPlan.ts'
import { chatPrompt } from '../src/chat.ts'
import { demoResult } from '../src/demo.ts'
import { applyProductionEdits, parseProductionEdits } from '../src/productionChat.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import { buildPrompt, parseResult, videoPrompt, wanPrompt } from '../src/skills.ts'

// Synthesize a deterministic 120 BPM track: quiet 0..8s intro, loud 8..20s chorus drop, soft 20..26s outro.
function syntheticTrack(sampleRate = 16000, durationSec = 26, bpm = 120) {
  const total = Math.round(sampleRate * durationSec)
  const samples = new Float32Array(total)
  const period = 60 / bpm
  for (let i = 0; i < total; i++) {
    const t = i / sampleRate
    const sectionGain = t < 8 ? 0.25 : t < 20 ? 0.95 : 0.22
    const phase = t % period
    const kick = Math.exp(-phase * 28) * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-phase * 20)) * phase)
    const pad = 0.18 * Math.sin(2 * Math.PI * 220 * t)
    samples[i] = sectionGain * (0.82 * kick + pad)
  }
  return samples
}

test('分析合成音频的 BPM、能量段落、强踩点与时长边界校验', () => {
  const samples = syntheticTrack(16000, 26, 120)
  const lrc = [
    '[ti:雨夜霓虹]',
    '[00:01.00] 霓虹落进积水里',
    '[00:08.00][00:14.00] 在重拍瞬间奔跑穿过黑夜',
    '[00:21.50] 留下一束微光',
  ].join('\n')
  const plan = analyzeAudioSamples(samples, 16000, { fileName: 'rain-neon.mp3', lyrics: lrc })
  assert.equal(plan.fileName, 'rain-neon.mp3')
  assert.equal(plan.duration, 26)
  assert.ok(plan.bpm >= 115 && plan.bpm <= 125, 'expected ~120 BPM, got ' + plan.bpm)
  assert.ok(plan.beats.length >= 40)
  assert.ok(plan.hits.length >= 6)
  assert.ok(plan.sections.length >= 3)
  assert.ok(plan.sections.some((s) => s.energy === 'high'))
  assert.ok(plan.sections.some((s) => s.energy === 'low'))
  assert.equal(plan.timedLyrics?.length, 4)
  assert.equal(plan.timedLyrics![1].start, 8)
  assert.equal(plan.timedLyrics![2].start, 14)
  assert.match(audioPlanSummary(plan), /0:26.*BPM.*4 句时间轴歌词/)
  assert.equal(formatTimecode(125.4, true), '2:05.4')

  const plain = parseLyrics('[ti:测试]\n第一行歌词\n第二行歌词', 30)
  assert.equal(plain.timedLyrics, undefined)
  assert.equal(plain.lyrics, '第一行歌词\n第二行歌词')

  assert.throws(() => analyzeAudioSamples(new Float32Array(16000), 16000), /至少 3 秒/)
  assert.throws(() => analyzeAudioSamples(new Float32Array(8000 * 601), 8000), /最长支持 10 分钟/)
})

test('音频成片提示词、分镜解析、转场踩点、离线演示与 MCP 状态视图完整打通', () => {
  const plan = analyzeAudioSamples(syntheticTrack(16000, 24, 120), 16000, {
    fileName: 'neon-rush.wav',
    lyrics: '[00:02.00] 街灯亮起\n[00:09.00] 冲破雨幕',
  })
  const p = makeProject({
    title: '霓虹疾走',
    prompt: '赛博雨夜追逐短片',
    audience: '年轻观众',
    style: presets[7],
    ratio: '9:16',
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    references: [],
    episodes: [emptyEpisode()],
    episodeMinutes: 0.4, // invalid (<0.5) ignored cleanly
    audioPlan: plan,
  })
  assert.equal(p.episodeMinutes, undefined)
  assert.equal(p.audioPlan?.fileName, 'neon-rush.wav')

  const outlinePrompt = buildPrompt(p, 'outline', 0, '')
  const bodyPrompt = buildPrompt(p, 'body', 0, '')
  const shotsPrompt = buildPrompt(p, 'shots', 0, '')
  assert.match(outlinePrompt, /音频驱动成片.*neon-rush\.wav/)
  assert.match(bodyPrompt, /街灯亮起/)
  assert.match(shotsPrompt, /transition.*beatCue/)
  assert.match(shotsPrompt, /22 至 26 秒/)

  // Run full offline demo pipeline on the audio project.
  for (const task of ['outline', 'body', 'analyze', 'shots'] as const) {
    Object.assign(p, demoResult(p, task, 0, ''))
  }
  const shots = p.episodes[0].shots
  assert.ok(shots.length >= 3)
  const totalSec = shots.reduce((n, s) => n + s.seconds, 0)
  assert.equal(totalSec, Math.round(plan.duration))
  assert.ok(shots.every((s) => s.transition && s.beatCue && s.dialogue === ''))

  // Parse explicit transition & beatCue returned by an AI storyboard director.
  const parsed = parseResult(
    p,
    'shots',
    0,
    JSON.stringify({
      shots: [
        {
          scene: '雨夜霓虹站台',
          characters: ['林昼'],
          camera: '特写，快速前推',
          description: '林昼猛然抬头，瞳孔映出电光青霓虹。',
          expectation: '1.5 秒重拍睁眼切光。',
          transition: '瞳孔匹配剪辑切入异世界',
          beatCue: '1.5 秒随爆发重拍抬头并闪烁电光',
          dialogue: '',
          seconds: 4,
        },
      ],
    }),
  )
  const aiShot = parsed.episodes![0].shots[0]
  assert.equal(aiShot.transition, '瞳孔匹配剪辑切入异世界')
  assert.equal(aiShot.beatCue, '1.5 秒随爆发重拍抬头并闪烁电光')
  assert.match(videoPrompt(p, aiShot), /瞳孔匹配剪辑切入异世界/)
  assert.match(wanPrompt(p, aiShot, '', p.assets), /1\.5 秒随爆发重拍抬头并闪烁电光/)

  // Verify shot-to-audio timeline window helper.
  const win = shotAudioCueInfo(plan, 8, 4)
  assert.ok(win.section)
  assert.ok(win.lyrics.includes('冲破雨幕'))

  // Verify storyboard director chat can edit transition & beatCue.
  const shotChat = chatPrompt(p, { kind: 'shots', episode: 1, shot: shots[0].id }, '把转场改成闪白硬切')
  assert.match(shotChat, /音频驱动成片/)
  const edits = parseProductionEdits(p, { kind: 'shots', episode: 1, shot: shots[0].id }, [
    { shot: 1, transition: '闪白硬切', beatCue: '2.0 秒踩鼓点定格' },
  ])
  const updated = applyProductionEdits(p, edits)
  assert.equal(updated.episodes[0].shots[0].transition, '闪白硬切')
  assert.equal(updated.episodes[0].shots[0].beatCue, '2.0 秒踩鼓点定格')

  // Verify automation plan & MCP summary omit binary data and skip voice when audio-only.
  const meta = summary(updated)
  assert.equal(meta.audioPlan?.fileName, 'neon-rush.wav')
  assert.equal(meta.audioPlan?.hasLyrics, true)
  const view = projectView(updated, 1) as { audioPlan?: { bpm: number }; items: { transition?: string }[] }
  assert.equal(view.audioPlan?.bpm, plan.bpm)
  assert.equal(view.items[0].transition, '闪白硬切')
  const actions = autoActions(
    { ...updated, mediaAgents: { image: { provider: 'demo' }, video: { provider: 'comfyui' } } },
    { episode: 1 },
  )
  assert.ok(!actions.includes('generate_voice'))
  assert.ok(actions.includes('generate_video'))
})
