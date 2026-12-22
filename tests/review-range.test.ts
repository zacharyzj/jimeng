import assert from 'node:assert/strict'
import test from 'node:test'
import { suggestedRange } from '../src/reviewRange.ts'

test('明确的集号、闭区间和起点用一基集号预选，兼容中文及全角数字', () => {
  for (const text of [
    '9-12集重新读一下并修改',
    '第9至第12集',
    '第 9 集到第 12 集',
    '第九到十二集',
    '第９～１２集',
  ])
    assert.deepEqual(suggestedRange(text, 15), { start: 9, end: 12 }, text)
  assert.deepEqual(suggestedRange('只改第2集', 12), { start: 2, end: 2 })
  assert.deepEqual(suggestedRange('从第9集开始', 12), { start: 9, end: 12 })
  assert.deepEqual(suggestedRange('第十集起逐集审阅', 12), { start: 10, end: 12 })
  assert.deepEqual(suggestedRange('第九十九到一百集', 100), { start: 99, end: 100 })
})

test('总集数、歧义、越界和反向区间均保留全剧供用户确认', () => {
  for (const text of [
    '整体过一下12集剧本',
    '逐集审阅全剧 12 集',
    '全剧检查，尤其是第2集',
    '先看第2集，再改第5集',
    '修改第2、3集',
    '第2、5-6集',
    '第3或第5集',
    '不要改第3集',
    '第3集以外',
    '第0集',
    '第十二到第十三集',
    '从第13集开始',
    '第8集至第5集',
    '审阅第3集到第7',
    '',
  ])
    assert.deepEqual(suggestedRange(text, 12), { start: 1, end: 12 }, text)
})
