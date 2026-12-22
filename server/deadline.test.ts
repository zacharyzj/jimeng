import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { withDeadline } from './deadline.ts'
import { generate, generateImage, generateVideo } from './providers.ts'

function mockTimers(t: TestContext) {
  const clocks: AbortController[] = []
  const delays: number[] = []
  t.mock.method(AbortSignal, 'timeout', (delay: number) => {
    const clock = new AbortController()
    clocks.push(clock)
    delays.push(delay)
    return clock.signal
  })
  return { clocks, delays }
}

const timeout = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')
const config = { deepseekKey: 'mock-key', geminiKey: 'mock-key' }

test('each request gets its own budget, and a late result cannot overwrite a timed-out episode', async (t) => {
  const { clocks, delays } = mockTimers(t)
  const session = new AbortController()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (++calls === 1) {
      clocks[0].abort(timeout())
      assert.ok(options.signal?.aborted)
    }
    return Response.json({ choices: [{ message: { content: '完成' } }] })
  })
  await assert.rejects(
    generate('deepseek', '审阅', [], config, session.signal),
    /DeepSeek 文字生成等待超时（已等待 60 分钟）。已达到最长等待时间/,
  )
  assert.equal(calls, 1)
  assert.equal(session.signal.aborted, false)
  assert.equal(
    await generate('deepseek', '继续', [], { ...config, textTimeoutMinutes: 45 }, session.signal),
    '完成',
  )
  assert.deepEqual(delays, [60 * 60_000, 45 * 60_000])
  assert.equal(calls, 2)
})

test('image and video requests use their own limits even with a custom text setting', async (t) => {
  const { clocks, delays } = mockTimers(t)
  const { signal } = new AbortController()
  const settings = { ...config, textTimeoutMinutes: 10 }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    clocks[calls++].abort(timeout())
    throw new DOMException('Aborted', 'AbortError')
  })
  await assert.rejects(generateImage('图', [], '9:16', settings, signal), /Gemini 图片生成等待超时.*60 分钟/)
  await assert.rejects(
    generateVideo('镜头', [], '9:16', 4, settings, signal),
    /Gemini 视频生成等待超时.*90 分钟/,
  )
  assert.deepEqual(delays, [60 * 60_000, 90 * 60_000])
  assert.equal(calls, 2)
})

test('the original user stop wins even when cleanup reports a timeout', async () => {
  const parent = new AbortController()
  const reason = new DOMException('用户已停止', 'AbortError')
  await assert.rejects(
    withDeadline(parent.signal, 20, 'Antigravity 文字生成', async (signal) => {
      parent.abort(reason)
      assert.equal(signal.reason, reason)
      throw timeout()
    }),
    (error) => error === reason,
  )
})

test('network timeouts do not expose request details or claim the full budget has elapsed', async (t) => {
  const { signal } = new AbortController()
  for (const code of ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT']) {
    const remote = t.mock.method(globalThis, 'fetch', async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(Error('private'), { code }) })
    })
    await assert.rejects(generate('deepseek', '审阅', [], config, signal), {
      message: 'DeepSeek 文字生成连接超时，请检查网络或服务状态后再重试。',
    })
    assert.equal(remote.mock.callCount(), 1)
    remote.mock.restore()
  }
})
