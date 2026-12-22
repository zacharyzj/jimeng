import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { renderLocal, soundRequest } from './local-render.ts'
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
  assert.deepEqual(order, [1, 2, 4])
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
