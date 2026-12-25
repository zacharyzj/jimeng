import assert from 'node:assert/strict'
import test from 'node:test'
import { characterVoice, voiceChange, voiceLabel } from '../src/characterVoice.ts'

test('千问声线设定跨造型保存，可仅修改或清空声线，不影响其他角色和旧版本', () => {
  const preset = { kind: 'preset', voice: 'Vivian' } as const
  const first = voiceChange({}, '沈知微', { kind: 'preset', voice: 'Serena' })
  const bound = voiceChange(first, ' 周掌印 ', { ...preset, acting: '  沉稳有威严  ' })
  const changed = voiceChange(bound, '周 掌印', { ...preset, acting: '略沙哑' })
  const cleared = voiceChange(changed, '周掌印', { ...preset, acting: '  ' })
  assert.deepEqual(characterVoice(structuredClone(bound), '周掌印'), { ...preset, acting: '沉稳有威严' })
  assert.deepEqual(characterVoice(changed, '周 掌印'), { ...preset, acting: '略沙哑' })
  assert.deepEqual(characterVoice(cleared, '周掌印'), preset)
  assert.deepEqual(characterVoice(cleared, '沈知微'), characterVoice(first, '沈知微'))
  assert.deepEqual(Object.keys(cleared.characterVoices ?? {}), ['沈知微', '周掌印'])
})

test('声线设定最多保存 80 字，切换到 Kokoro 不携带千问设定', () => {
  const long = '温柔'.repeat(45)
  const preset = { kind: 'preset', voice: 'Serena' } as const
  const qwen = voiceChange({}, '沈知微', { ...preset, acting: long })
  assert.deepEqual(characterVoice(qwen, '沈知微'), { ...preset, acting: long.slice(0, 80) })
  const kokoro = { kind: 'preset', voice: 'kokoro:47' } as const
  const changed = voiceChange(qwen, '沈知微', { ...kokoro, acting: '语气温柔', design: true })
  assert.deepEqual(characterVoice(changed, '沈知微'), kokoro)
})

test('VoiceDesign 必须具备声线设定，关闭后沿用原预设和描述', () => {
  const preset = { kind: 'preset', voice: 'Vivian', acting: '声音低沉、成熟' } as const
  const design = { ...preset, design: true }
  assert.throws(() => voiceChange({}, '周掌印', { ...design, acting: '  ' }), /声线设定/)
  const enabled = voiceChange({}, '周掌印', design)
  assert.deepEqual(characterVoice(structuredClone(enabled), '周 掌印'), design)
  assert.equal(voiceLabel(characterVoice(enabled, '周掌印')), '千问 VoiceDesign')
  const restored = voiceChange(enabled, '周掌印', { ...design, design: false })
  assert.deepEqual(characterVoice(restored, '周掌印'), preset)
  assert.equal(voiceLabel(characterVoice(restored, '周掌印')), '芊悦 · 明亮女声')
})
