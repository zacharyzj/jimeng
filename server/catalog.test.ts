import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { fallbackCatalog } from '../src/modelCatalog.ts'
import { checkedOptions, transportCatalog } from './catalog.ts'

test('a role can follow service defaults or specify a model without overriding its effort', () => {
  assert.deepEqual(checkedOptions('codex', {}), { model: undefined, effort: undefined })
  assert.deepEqual(checkedOptions('deepseek', { model: 'custom-v2' }), {
    model: 'custom-v2',
    effort: undefined,
  })
  assert.deepEqual(checkedOptions('harness', { model: 'deepseek-v4-pro', effort: 'off' }), {
    model: 'deepseek-v4-pro',
    effort: 'off',
  })
})

test('validate each effort against the specific model and provider before calling a CLI', () => {
  for (const model of ['--help', '\n', 'a/../b', 'a".txt', 123, null]) {
    assert.throws(() => checkedOptions('codex', { model }), /模型/)
  }
  assert.throws(() => checkedOptions('codex', { effort: 'high' }), /思考强度/)
  assert.throws(() => checkedOptions('harness', { model: 'unlisted' }), /不支持此模型/)
  assert.throws(() => checkedOptions('deepseek', { model: 'custom-v2', effort: 'high' }), /思考强度/)
  assert.throws(() => checkedOptions('deepseek', { model: 'deepseek-flash', effort: 'medium' }), /思考强度/)
  assert.throws(
    () => checkedOptions('antigravity', { model: 'gemini-pro-orchestrator', effort: 'low' }),
    /思考强度/,
  )
  const selected = { model: 'specific-model', effort: 'xhigh' }
  const catalog = { ...fallbackCatalog, codex: [{ id: selected.model, label: 'Test', efforts: ['xhigh'] }] }
  assert.deepEqual(checkedOptions('codex', selected, catalog), selected)
  assert.throws(() => checkedOptions('antigravity', selected, catalog), /思考强度/)
})

test('Gemini CLI and API expose separate thinking levels and leave the source catalog untouched', () => {
  const selection = { model: 'gemini-3.1-pro-preview', effort: 'medium' }
  const cli = transportCatalog(true)
  assert.ok(!cli.gemini.some((m) => m.id === 'gemini-helium'))
  assert.throws(() => checkedOptions('gemini', { model: 'gemini-3.8-flash', effort: 'low' }, cli), /思考强度/)
  assert.throws(() => checkedOptions('gemini', selection, cli), /思考强度/)
  assert.equal(checkedOptions('gemini', { ...selection, effort: 'low' }, cli).effort, 'low')
  assert.deepEqual(checkedOptions('gemini', selection, transportCatalog(false)), selection)
})
