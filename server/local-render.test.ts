import { strict as assert } from 'node:assert'
import fs from 'node:fs'
import { test } from 'node:test'
import { renderLocal, soundRequest, soundStatus } from './local-render.ts'

test('本机显卡任务串行运行，排队时取消不会启动模型，失败后正常继续', async () => {
  const order: number[] = []
  const c = new AbortController()
  const signal = new AbortController().signal
  const first = renderLocal(signal, async () => {
    order.push(1)
    await new Promise((r) => setTimeout(r, 15))
    order.push(2)
    throw Error('failed')
  })
  const next = renderLocal(c.signal, async () => {
    order.push(3)
  })
  c.abort()
  const last = renderLocal(signal, async () => {
    order.push(4)
  })
  const results = await Promise.allSettled([first, next, last])
  assert.deepEqual(
    results.map((r) => r.status),
    ['rejected', 'rejected', 'fulfilled'],
  )
  assert.equal(results[1].status === 'rejected' && results[1].reason, c.signal.reason)
  assert.deepEqual(order, [1, 2, 4])
})

test('已取消的本机声音任务保留原始原因，不启动计时或检查组件', async (t) => {
  const timer = t.mock.method(AbortSignal, 'timeout')
  const signal = AbortSignal.abort()
  for (const data of [
    { kind: 'speech', voice: 'Vivian', text: '测试' },
    { kind: 'sync', video: '视频', audio: '音频' },
    { kind: 'music', prompt: '钢琴', seconds: 30 },
  ]) {
    await assert.rejects(soundRequest(data, signal), (error: unknown) => error === signal.reason)
  }
  assert.equal(timer.mock.callCount(), 0)
})

test('声音状态探测最多等待 20 秒，出队后配音与配乐各 60 分钟、口型同步 90 分钟', async (t) => {
  const delays: number[] = []
  t.mock.method(fs, 'existsSync', () => true)
  // Expire before invoke can spawn a local Python interpreter, even on machines with models installed.
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    delays.push(ms)
    return AbortSignal.abort(new DOMException('timeout', 'TimeoutError'))
  })
  await soundStatus()
  assert.deepEqual(delays, [20_000, 20_000, 20_000])
  delays.length = 0
  const signal = new AbortController().signal
  const first = renderLocal(signal, async () => assert.deepEqual(delays, []))
  const speech = soundRequest({ kind: 'speech', voice: 'Vivian', text: '测试' }, signal)
  const music = soundRequest({ kind: 'music', prompt: '钢琴', seconds: 30 }, signal)
  const sync = soundRequest({ kind: 'sync', audio: '音频', video: '视频' }, signal)
  await Promise.all([
    first,
    assert.rejects(speech, /本机配音等待超时.*60 分钟/),
    assert.rejects(music, /本机背景音乐生成等待超时.*60 分钟/),
    assert.rejects(sync, /本机口型同步等待超时.*90 分钟/),
  ])
  assert.deepEqual(delays, [60 * 60_000, 60 * 60_000, 90 * 60_000])
  assert.equal(signal.aborted, false)
})

test('本机音频接口拒绝未知脚本、任意音色和超长配乐', async () => {
  const signal = new AbortController().signal
  for (const data of [
    { kind: 'cmd' },
    { kind: 'speech', voice: '__proto__', text: '测试' },
    { kind: 'music', prompt: '测试', seconds: 121 },
    { kind: 'sync', video: 'D:/file' },
  ])
    await assert.rejects(soundRequest(data, signal))
})
