import assert from 'node:assert/strict'
import test from 'node:test'
import {
  characterVoice,
  referenceWav,
  voiceChange,
  voiceKey,
  voiceLabel,
  type CharacterVoice,
} from '../src/characterVoice.ts'
import { buildPrompt } from '../src/skills.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'

function decoded(seconds: number, level = 0.125) {
  const length = seconds * 24000
  return {
    sampleRate: 24000,
    length,
    numberOfChannels: 2,
    getChannelData: (n: number) => new Float32Array(length).fill(level * (n ? 3 : 1)),
  }
}

test('同角色按名称共享，更新和移除音色均保留其他角色及旧数据', () => {
  assert.equal(voiceKey('  顾　清  '), '顾清')
  assert.equal(voiceKey('ＷＥＮＤＹ  Li'), 'wendy li')
  const initial = voiceChange({}, ' 顾清 ', { kind: 'preset', voice: 'Serena' })
  const both = voiceChange(initial, '晴子', { kind: 'preset', voice: 'Ono_Anna' })
  const changed = voiceChange(both, '顾 清', { kind: 'preset', voice: 'Vivian' })
  assert.equal(voiceLabel(characterVoice(initial, '顾清')), '苏瑶 · 温柔女声')
  assert.equal(voiceLabel(characterVoice(changed, '顾清')), '芊悦 · 明亮女声')
  assert.equal(characterVoice(changed, '晴子')?.kind, 'preset')
  const removed = voiceChange(changed, '顾清')
  assert.equal(characterVoice(removed, '顾清'), undefined)
  assert.equal(characterVoice(removed, '晴子')?.kind, 'preset')
  assert.equal(voiceChange(removed, '晴子').characterVoices, undefined)
  assert.equal(characterVoice(initial, '__proto__'), undefined)
  assert.throws(() => voiceChange(initial, ' '))
})

test('参考录音保存为单声道 PCM WAV，时长及静音校验生效', async () => {
  const audio = referenceWav(decoded(3))
  const data = Buffer.from(await audio.arrayBuffer())
  assert.equal(audio.type, 'audio/wav')
  assert.equal(data.length, 44 + 3 * 24000 * 2)
  assert.equal(data.toString('ascii', 0, 4), 'RIFF')
  assert.equal(data.readUInt16LE(20), 1)
  assert.equal(data.readUInt16LE(22), 1)
  assert.equal(data.readUInt32LE(24), 24000)
  assert.equal(data.readUInt16LE(34), 16)
  assert.equal(data.readUInt32LE(40), data.length - 44)
  assert.equal(data.readInt16LE(44), 8192)
  assert.equal(referenceWav(decoded(20)).size, 44 + 20 * 24000 * 2)
  assert.throws(() => referenceWav(decoded(2.5)), /3 至 20/)
  assert.throws(() => referenceWav(decoded(21)), /3 至 20/)
  assert.throws(() => referenceWav(decoded(3, 0)), /无声/)
})

test('未授权录音不生效，绑定信息不进入剧本和分镜提示词', () => {
  const project = makeProject({
    title: '灯',
    prompt: '灯光',
    audience: '中国大陆观众',
    ratio: '9:16',
    style: presets[0],
    references: [],
    episodes: [emptyEpisode()],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
  })
  const ref: CharacterVoice = {
    kind: 'reference',
    audio: referenceWav(decoded(3)),
    authorized: true,
    id: 'private-test-id',
    text: '这是一句私有录音原文。',
  }
  const bound = { ...project, ...voiceChange(project, '阿星', ref) }
  assert.equal(characterVoice(bound, '阿星'), ref)
  assert.equal(
    characterVoice(
      voiceChange(project, '阿星', { ...ref, authorized: false } as unknown as CharacterVoice),
      '阿星',
    ),
    undefined,
  )
  for (const name of ['outline', 'body', 'analyze', 'shots'] as const)
    assert.doesNotMatch(
      buildPrompt(bound, name, 0, ''),
      /私有录音|characterVoices|private-test-id|audio\/wav/,
    )
})
