import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici'

test('native fetch uses the task deadline instead of 300s header/body timeouts only for model calls', async (t) => {
  const original = getGlobalDispatcher()
  const mock = new MockAgent()
  mock.disableNetConnect()
  const budgets: unknown[] = []
  const dispatcher = mock.compose((dispatch) => (options, handler) => {
    budgets.push([options.headersTimeout, options.bodyTimeout])
    return dispatch(options, handler)
  })
  setGlobalDispatcher(dispatcher)
  t.after(async () => {
    setGlobalDispatcher(original)
    await mock.close()
  })
  const { generate } = await import('./providers.ts')
  const endpoint = mock.get('https://api.deepseek.com')
  endpoint
    .intercept({ path: '/chat/completions', method: 'POST' })
    .reply(200, { choices: [{ message: { content: '审阅完成' } }] })
  const controller = new AbortController()
  assert.equal(await generate('deepseek', '审阅', [], { deepseekKey: 'mock' }, controller.signal), '审阅完成')
  const { comfyStatus } = await import('./comfy.ts')
  for (const port of [8188, 8000, 8191]) {
    mock
      .get('http://127.0.0.1:' + port)
      .intercept({ path: '/system_stats' })
      .reply(200, {})
  }
  await comfyStatus(controller.signal)
  assert.deepEqual(budgets, [
    [0, 0],
    [0, 0],
    [0, 0],
    [0, 0],
  ])
  controller.abort()
  await assert.rejects(comfyStatus(controller.signal), { name: 'AbortError' })
  assert.equal(getGlobalDispatcher(), dispatcher)
  mock.assertNoPendingInterceptors()
})
