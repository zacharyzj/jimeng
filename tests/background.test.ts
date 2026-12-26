import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { BackgroundTasks } from '../src/background.ts'

const batch = { kind: 'video', title: '生成视频', batch: true, pausable: true } as const
const render = { kind: 'image', title: '生成图片', gpu: true } as const

// Enumerate just the saved keys, like window.localStorage. Never touch a real profile.
const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
test.beforeEach(() => {
  const entries: Record<string, string> = Object.create(null)
  Object.defineProperties(entries, {
    getItem: { value: (key: string) => entries[key] ?? null },
    setItem: { value: (key: string, value: string) => (entries[key] = value) },
    removeItem: { value: (key: string) => delete entries[key] },
  })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: entries })
})
test.afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'localStorage', original)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

test('单项目排他，Agent 占用时拒绝手动任务，其他项目的导出仍可并行', async () => {
  const queue = new BackgroundTasks()
  queue.blocked = (id) => id === 'agent'
  const first = queue.begin('a', batch)!
  await first.step({ episode: 1 }, true)
  assert.equal(queue.begin('a', render), undefined)
  assert.equal(queue.begin('agent', render), undefined)
  assert.equal(queue.current('a'), first)
  assert.equal(queue.records.length, 1)
  await queue.run('b', { kind: 'export', title: '导出本集' }, async (task) => {
    task.progress('合并', 42.9)
    return '导出成功'
  })
  assert.equal(queue.records[0].state, 'completed')
  assert.equal(queue.records[0].percent, 100)
  assert.equal(queue.active, 1)
  first.end()
  const retry = queue.begin('a', render)!
  assert.notEqual(retry.record.id, first.record.id)
  retry.end()
  assert.equal(queue.active, 0)
})

test('手动和 Agent 共用 GPU，置顶只改变等待顺序，取消排队任务不启动模型', async () => {
  const queue = new BackgroundTasks()
  const holder = queue.begin('a', batch)!
  await holder.step({}, true)
  const order: string[] = []
  const submit = (id: string) =>
    queue.run(id, render, async () => {
      order.push(id)
    })
  const first = submit('b')
  const cancel = submit('c')
  const agent = queue.withGpu('agent', new AbortController().signal, async () => order.push('agent'))
  const last = submit('d')
  const positions = () => ['b', 'c', 'agent', 'd'].map((id) => queue.position(id))
  assert.deepEqual(positions(), [1, 2, 3, 4])
  queue.prioritize('d')
  assert.deepEqual(positions(), [2, 3, 4, 1])
  const waiting = queue.current('c')!
  assert.equal(waiting.record.state, 'queued')
  queue.stop('c')
  await cancel
  assert.equal(waiting.record.state, 'cancelled')
  assert.deepEqual(positions(), [2, 0, 3, 1])
  assert.deepEqual(order, [])
  holder.end()
  await Promise.all([first, last, agent])
  assert.deepEqual(order, ['d', 'b', 'agent'])
  assert.equal(queue.active, 0)
})

test('暂停在镜头边界释放 GPU，恢复需重新排队，等待暂停的时间单独计入', async (t) => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const queue = new BackgroundTasks()
  const a = queue.begin('a', batch)!
  await a.step({ shotId: 'one' }, true)
  a.pause()
  assert.equal(a.record.state, 'pausing')
  const b = queue.begin('b', render)!
  const entered = b.step({}, true)
  assert.equal(queue.position('b'), 1)
  const next = a.step({ shotId: 'two' }, true)
  await entered
  assert.equal(a.record.state, 'paused')
  assert.equal(b.record.state, 'running')
  assert.equal(queue.begin('a', batch), undefined)
  now += 5000
  a.resume()
  await nextTurn()
  assert.equal(a.record.state, 'queued')
  assert.equal(queue.position('a'), 1)
  b.end()
  await next
  assert.equal(a.record.state, 'running')
  assert.equal(a.record.shotId, 'two')
  assert.equal(a.record.pausedMs, 5000)
  a.end()
  assert.equal(queue.active, 0)
})

test('手动批量等待显卡时暂停可立即退出队列，继续后才占用显卡', async () => {
  const queue = new BackgroundTasks()
  const holder = queue.begin('a', render)!
  await holder.step({}, true)
  const batchTask = queue.begin('b', batch)!
  const pending = batchTask.step({ episode: 1, remaining: ['x', 'y'] }, true)
  assert.equal(queue.position('b'), 1)
  batchTask.pause()
  await nextTurn()
  assert.equal(batchTask.record.state, 'paused')
  assert.equal(queue.position('b'), 0)
  holder.end()
  const reload = new BackgroundTasks()
  reload.restore(new Set(['b']))
  assert.deepEqual(reload.records[0].remaining, ['x', 'y'])
  assert.equal(reload.active, 0)
  batchTask.resume()
  await pending
  assert.equal(batchTask.record.state, 'running')
  batchTask.end()
})

test('停止已暂停的批次可唤醒等待，不继续下一镜，也不保留重启提示', async () => {
  const queue = new BackgroundTasks()
  const shots: string[] = []
  const done = queue.run('a', batch, async (task) => {
    for (const shotId of ['one', 'two']) {
      await task.step({ shotId }, true)
      shots.push(shotId)
      task.pause()
    }
  })
  await nextTurn()
  const task = queue.current('a')!
  assert.equal(task.record.state, 'paused')
  queue.stop('a')
  await done
  assert.equal(task.signal.aborted, true)
  assert.equal(task.record.state, 'cancelled')
  assert.deepEqual(shots, ['one'])
  assert.equal(queue.active, 0)
  assert.deepEqual(Object.keys(localStorage), [])
})

test('手动任务或 Agent 异常退出后均释放 GPU，后续任务正常完成', async () => {
  const queue = new BackgroundTasks()
  const failed = queue.run('a', render, async () => {
    throw Error('显存不足')
  })
  const first = queue.current('a')!
  const agent = queue.withGpu('agent', new AbortController().signal, async () => {
    throw Error('渲染失败')
  })
  const done = queue.run('b', render, async () => '完成一张')
  const last = queue.current('b')!
  await Promise.all([failed, assert.rejects(agent, /渲染失败/), done])
  assert.equal(first.record.state, 'failed')
  assert.equal(first.record.detail, '显存不足')
  assert.equal(last.record.state, 'completed')
  assert.equal(last.record.detail, '完成一张')
  assert.equal(queue.active, 0)
})

test('重启只恢复已有项目的导航信息，不重放任务，不保存模型、提示、云端编号和错误详情', async () => {
  const queue = new BackgroundTasks()
  const task = queue.begin('a', {
    ...batch,
    reveal: () => assert.fail('不应自动打开旧镜头'),
    model: 'private-model',
  })!
  await task.step({ episode: 2, shotId: 's2', detail: 'private-prompt', percent: 40 }, true)
  task.progress('private-cloud-ticket')
  const failed = queue.begin('b', { kind: 'sound', title: '处理本镜', panel: 'post', shotId: 's1' })!
  failed.end('private-error')
  queue.begin('removed', render)
  queue.begin('receipt', { kind: 'receipt', title: '查询任务' })
  assert.equal(Object.keys(localStorage).length, 3)
  assert.doesNotMatch(JSON.stringify(localStorage), /private-|receipt/)
  const restored = new BackgroundTasks()
  const ids = new Set(['a', 'b', 'receipt'])
  restored.restore(ids)
  restored.restore(ids)
  assert.equal(restored.active, 0)
  assert.equal(restored.records.length, 2)
  const video = restored.records.find((item) => item.id === task.record.id)!
  const post = restored.records.find((item) => item.id === failed.record.id)!
  assert.equal(video.state, 'interrupted')
  assert.equal(video.episode, 2)
  assert.equal(video.shotId, 's2')
  assert.equal(video.batch, true)
  assert.equal(post.state, 'failed')
  assert.equal(post.panel, 'post')
  assert.equal(post.shotId, 's1')
  assert.doesNotMatch(JSON.stringify(restored.records), /private-/)
  restored.clear(video.id)
  const reopened = new BackgroundTasks()
  reopened.restore(ids)
  assert.deepEqual(
    reopened.records.map((item) => item.id),
    [post.id],
  )
})
