import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { inspirationPrompt, offlineInspiration, readInspiration } from '../src/inspiration.ts'
import { presets } from '../src/project.ts'

const options = { audience: '家庭观众', count: 5, ratio: '16:9' }

test('每个预设有独立的离线故事，自定义风格也带入风格描述和创作设置', () => {
  const custom = { name: '剪纸', prompt: '红色剪影与镂空层叠', image: '私有参考图' }
  const titles = new Set<string>()
  for (const style of [...presets, custom]) {
    const offline = offlineInspiration({ ...options, style })
    const title = offline.match(/《(.+?)》/)?.[1]
    assert.ok(title)
    titles.add(title)
    for (const text of [offline, inspirationPrompt({ ...options, style })]) {
      for (const field of [style.name, style.prompt, '家庭观众', '5 集', '16:9'])
        assert.ok(text.includes(field))
      assert.ok(!text.includes(style.image))
    }
  }
  assert.equal(titles.size, presets.length + 1)
})

test('简化场景示例保留选择的风格，线上和离线均按少人、固定地点构思', () => {
  for (const style of presets) {
    const brief = { ...options, style }
    for (const make of [offlineInspiration, inspirationPrompt]) {
      assert.doesNotMatch(make(brief), /简化场景/)
      const result = make({ ...brief, simpleScenes: true })
      assert.ok(result.includes(style.name))
      assert.match(result, /固定地点.*一至两人.*一个动作/)
      assert.ok(!result.includes(style.image))
    }
  }
})

test('清除编剧返回的代码围栏，异常内容不能替换用户构想', () => {
  assert.equal(readInspiration(' ```text\n《雨夜》\n``` '), '《雨夜》')
  for (const invalid of [' ', undefined, {}, 'x'.repeat(4001)]) assert.throws(() => readInspiration(invalid))
})
