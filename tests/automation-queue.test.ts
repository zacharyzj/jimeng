import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { disabledAccess, jobView, WorkflowQueue } from '../src/automationQueue.ts'
import { emptyEpisode, makeProject, presets } from '../src/project.ts'
import type { JobState, WorkflowLedger } from '../src/automationTypes.ts'
import type { Project, Shot } from '../src/types.ts'

type Host = ConstructorParameters<typeof WorkflowQueue>[0]
type JobView = ReturnType<typeof jobView>
const write = { ...disabledAccess, scope: '*', write: true }

function make(title: string) {
  const shots: Shot[] = ['码头', '渡轮'].map((scene, i) => ({
    id: title + i,
    scene,
    description: '海风',
    characters: [],
    camera: '远景',
    dialogue: '',
    seconds: 3,
    firstFrame: 'data:image/jpeg;base64,YQ==',
    video: new Blob(['clip']),
    videoSource: 'demo',
  }))
  const p = makeProject({
    title,
    prompt: '',
    audience: '',
    style: presets[0],
    ratio: '9:16',
    references: [{ type: 'text', data: 'private source material', name: 'notes' }],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [{ ...emptyEpisode(), body: '海风', shots }],
  })
  p.mediaAgents = { image: { provider: 'demo' }, video: { provider: 'demo' } }
  return p
}

// Store detached snapshots as IndexedDB does. Never launch a model, open a
// network listener or access an actual desktop profile from queue tests.
function setup(run: Host['run'] = async (p) => p) {
  const a = make('已共享'),
    b = make('未共享')
  const projects = new Map([a, b].map((p) => [p.id, p]))
  const ledgers = new Map<string, WorkflowLedger>()
  const host: Host = {
    projects: () => Array.from(projects.values()),
    ledger: (id) => ledgers.get(id),
    busy: () => false,
    connections: () => undefined,
    async persist(p, ledger) {
      projects.set(p.id, structuredClone(p))
      ledgers.set(p.id, structuredClone(ledger))
    },
    async exportFile() {
      throw Error('未授权文件写入')
    },
    external: () => false,
    changed() {},
    run,
  }
  const queue = new WorkflowQueue(host)
  queue.configure(write)
  const args = { projectId: a.id, episode: 1, requestId: 'job-a' }
  return { a, b, projects, ledgers, host, queue, args }
}

function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

async function status(queue: WorkflowQueue, jobId: string) {
  return (await queue.call('get_job_status', { jobId })) as JobView
}

// Wait for the final ledger write and unlock, not just the visible state.
async function finish(q: WorkflowQueue, id: string, state: JobState) {
  const item = q.jobs.find((j) => j.jobId === id)!
  for (let n = 0; n < 100 && q.locked(item.request.projectId); n++) await nextTurn()
  assert.equal(q.locked(item.request.projectId), false)
  assert.equal(item.state, state, item.error)
  return item
}

test('未启用不提供数据，限制项目范围、写入、覆盖和联网权限，查询不携带二进制或参考资料', async () => {
  const { a, b, queue, host, args, ledgers } = setup(async () => assert.fail('不应执行'))
  queue.configure(disabledAccess)
  await assert.rejects(queue.call('list_projects', {}))
  queue.configure({ ...disabledAccess, scope: a.id })
  const visible = (await queue.call('list_projects', {})) as { projects: { projectId: string }[] }
  assert.deepEqual(
    visible.projects.map((p) => p.projectId),
    [a.id],
  )
  await assert.rejects(queue.call('get_project', { projectId: b.id }))
  const detail = await queue.call('get_project', { projectId: a.id, episode: 1, shot: 1 })
  assert.doesNotMatch(JSON.stringify(detail), /data:image|private source material|未共享/)
  await assert.rejects(queue.call('generate_audio', args), /只读/)
  queue.configure({ ...write, scope: a.id })
  await assert.rejects(queue.call('create_project', { requestId: 'create', title: '新作', idea: '短剧' }))
  await assert.rejects(queue.call('generate_audio', { ...args, projectId: b.id }))
  await assert.rejects(queue.call('repair_shot', { ...args, shot: 1, overwrite: true }), /替换|返工/)
  host.external = (_, r) => r.action === 'generate_video'
  const plan = (await queue.call('plan_episode', { projectId: a.id, episode: 1 })) as {
    steps: { action: string; external: boolean }[]
  }
  assert.equal(plan.steps.find((s) => s.action === 'generate_video')?.external, true)
  await assert.rejects(queue.call('auto_direct', args), /联网|外部/)
  assert.equal(queue.jobs.length, 0)
  assert.equal(ledgers.size, 0)
})

test('仅新工程模式只共享通过 MCP 创建的项目，重复创建不复制项目，重启仍能定位', async () => {
  const { queue, host, projects } = setup()
  queue.configure({ ...write, scope: 'new' })
  const args = {
    title: '船票',
    idea: '一段码头重逢的故事',
    episodes: 2,
    style: presets[0].name,
    requestId: 'same-idea',
  }
  const [first, again] = await Promise.all([
    queue.call('create_project', args),
    queue.call('create_project', args),
  ])
  assert.deepEqual(first, again)
  assert.equal(projects.size, 3)
  await assert.rejects(queue.call('create_project', { ...args, episodes: 1 }), /requestId/)
  const reopened = new WorkflowQueue(host)
  reopened.configure({ ...write, scope: 'new' })
  const list = (await reopened.call('list_projects', {})) as { projects: unknown[] }
  assert.deepEqual(list.projects, [first])
  assert.deepEqual(await reopened.call('create_project', args), first)
})

test('按集和单镜读取资产时包括全剧通用项，不暴露图片数据或其他集专用项', async () => {
  const { a, queue } = setup()
  a.assets = [[], [1], [2]].map((episodes, i) => ({
    id: String(i),
    kind: 'scene',
    name: ['全剧', '第一集', '第二集'][i],
    description: '',
    variant: '',
    image: 'data:image/jpeg;base64,YQ==',
    episodes,
  }))
  for (const shot of [1, undefined]) {
    const result = (await queue.call('get_project', { projectId: a.id, episode: 1, shot })) as {
      assets: { name: string }[]
    }
    assert.deepEqual(
      result.assets.map((asset) => asset.name),
      ['全剧', '第一集'],
    )
    assert.doesNotMatch(JSON.stringify(result), /data:image/)
  }
})

test('并发提交和重启后重发同一 requestId 仅执行一次，参数冲突拒绝，隐藏任务指令', async () => {
  const hold = gate()
  let calls = 0
  const { queue, args, host, b } = setup(async (p, ctx) => {
    calls++
    await hold.promise
    await ctx.checkpoint(p, 'one', '已存')
    return p
  })
  const input = { ...args, shot: 1, instruction: '私人制作要求' }
  const [first, again] = (await Promise.all([
    queue.call('generate_video', input),
    queue.call('generate_video', { ...input }),
  ])) as JobView[]
  assert.equal(first.jobId, again.jobId)
  assert.equal(queue.jobs.length, 1)
  assert.equal(queue.locked(args.projectId), true)
  await assert.rejects(queue.call('generate_video', { ...input, shot: 2 }), /requestId/)
  await assert.rejects(queue.call('generate_audio', args), /requestId/)
  hold.open()
  await finish(queue, first.jobId, 'completed')
  const restored = new WorkflowQueue(host)
  restored.configure(write)
  const after = (await restored.call('generate_video', input)) as JobView
  assert.equal(after.jobId, first.jobId)
  assert.equal(after.state, 'completed')
  assert.doesNotMatch(JSON.stringify(after), /私人制作要求/)
  restored.configure({ ...write, scope: b.id })
  await assert.rejects(status(restored, first.jobId))
  assert.deepEqual(await restored.call('list_jobs', {}), [])
  assert.equal(calls, 1)
})

test('暂停在检查点生效，项目与标记共同落盘，意外退出重新打开只暂停，显式继续跳过已完成镜头', async () => {
  const hold = gate(),
    entered = gate()
  const done: number[] = []
  const { a, queue, args, host, projects, ledgers } = setup(async (p, ctx) => {
    if (!ctx.done('first')) {
      entered.open()
      await hold.promise
      done.push(1)
      p = { ...p, title: '已完成第一镜' }
      await ctx.checkpoint(p, 'first', '第一镜')
    }
    done.push(2)
    await ctx.checkpoint(p, 'second', '第二镜')
    return p
  })
  const job = (await queue.call('generate_audio', args)) as JobView
  await entered.promise
  const paused = (await queue.call('pause_job', { jobId: job.jobId })) as JobView
  assert.equal(paused.state, 'pausing')
  hold.open()
  await finish(queue, job.jobId, 'paused')
  assert.deepEqual(done, [1])
  assert.equal(projects.get(a.id)?.title, '已完成第一镜')
  await queue.call('update_project', { projectId: a.id, title: '续作版' })
  const saved = ledgers.get(a.id)!.jobs[0]
  assert.equal(saved.base, projects.get(a.id)?.updated)
  assert.equal(saved.keys.length, 1)
  saved.state = 'running'
  const restarted = new WorkflowQueue(host)
  restarted.configure(write)
  await nextTurn()
  assert.equal((await status(restarted, job.jobId)).state, 'paused')
  assert.deepEqual(done, [1])
  await restarted.call('resume_job', { jobId: job.jobId })
  await finish(restarted, job.jobId, 'completed')
  assert.deepEqual(done, [1, 2])
  assert.equal(projects.get(a.id)?.title, '续作版')
})

test('失败后不自动重试，重发返回原状态，显式续作只运行未完成项且不会泄露密钥', async () => {
  let first = 0,
    second = 0
  const { queue, args } = setup(async (p, ctx) => {
    if (!ctx.done('first')) {
      first++
      await ctx.checkpoint(p, 'first', '完成第一镜')
    }
    if (++second === 1) throw Error('token=secret-abc Bearer private-xyz')
    return p
  })
  const job = (await queue.call('generate_video', args)) as JobView
  await finish(queue, job.jobId, 'blocked')
  const repeated = (await queue.call('generate_video', args)) as JobView
  assert.equal(repeated.state, 'blocked')
  assert.doesNotMatch(repeated.error!, /secret-abc|private-xyz/)
  assert.equal(second, 1)
  await queue.call('resume_job', { jobId: job.jobId })
  await finish(queue, job.jobId, 'completed')
  assert.deepEqual([first, second], [1, 2])
})

test('跨项目的任务串行运行，排队项可暂停且不阻塞下一项', async () => {
  const hold = gate(),
    entered = gate()
  const order: string[] = []
  let active = 0,
    peak = 0
  const { a, b, queue, args } = setup(async (p, ctx) => {
    order.push(ctx.request.requestId)
    peak = Math.max(peak, ++active)
    entered.open()
    await hold.promise
    active--
    return p
  })
  const first = (await queue.call('generate_audio', args)) as JobView
  await entered.promise
  const next = (await queue.call('generate_audio', {
    ...args,
    projectId: b.id,
    requestId: 'job-b',
  })) as JobView
  const last = (await queue.call('generate_audio', { ...args, requestId: 'job-c' })) as JobView
  assert.equal(next.state, 'queued')
  assert.equal(queue.locked(a.id), true)
  assert.equal(queue.locked(b.id), true)
  await queue.call('pause_job', { jobId: next.jobId })
  assert.equal(queue.locked(b.id), false)
  hold.open()
  await finish(queue, first.jobId, 'completed')
  await finish(queue, last.jobId, 'completed')
  assert.deepEqual(order, ['job-a', 'job-c'])
  await queue.call('resume_job', { jobId: next.jobId })
  await finish(queue, next.jobId, 'completed')
  assert.deepEqual(order, ['job-a', 'job-c', 'job-b'])
  assert.equal(peak, 1)
})

test('只允许排队任务提前一位或置顶，不打断当前工作，不改变其余顺序', async () => {
  const hold = gate()
  const order: string[] = []
  const { a, b, queue, args } = setup(async (p, ctx) => {
    order.push(ctx.request.requestId)
    await hold.promise
    return p
  })
  const enqueue = async (requestId: string, projectId = a.id) =>
    (await queue.call('generate_audio', { ...args, requestId, projectId })) as JobView
  const running = await enqueue('first')
  const paused = await enqueue('paused')
  await queue.call('pause_job', { jobId: paused.jobId })
  await enqueue('a')
  await enqueue('b', b.id)
  const c = await enqueue('c')
  const d = await enqueue('d', b.id)
  await assert.rejects(queue.moveQueued(running.jobId), /排队/)
  await assert.rejects(queue.moveQueued(paused.jobId), /排队/)
  await assert.rejects(queue.moveQueued('missing'), /排队/)
  await queue.moveQueued(c.jobId, 'up')
  await queue.moveQueued(d.jobId, 'top')
  assert.deepEqual(order, ['first'])
  assert.deepEqual(
    queue.jobs.filter((j) => j.state === 'queued').map((j) => j.request.requestId),
    ['d', 'a', 'c', 'b'],
  )
  hold.open()
  await finish(queue, c.jobId, 'completed')
  await finish(queue, d.jobId, 'completed')
  assert.deepEqual(order, ['first', 'd', 'a', 'c', 'b'])
  await assert.rejects(queue.moveQueued(d.jobId), /排队/)
})

test('自动制作的云端形象、分镜配图和离线视频不占用其他工程的本机显卡队列', async () => {
  const ran: string[] = []
  const { queue, a, args, host } = setup(async (p, ctx) => {
    ran.push(ctx.request.action)
    return p
  })
  a.mediaAgents!.image = { provider: 'custom' }
  host.withGpu = async () => assert.fail('不应等待本机显卡')
  for (const action of ['generate_assets', 'generate_frames', 'generate_video']) {
    const job = (await queue.call(action, { ...args, requestId: action })) as JobView
    await finish(queue, job.jobId, 'completed')
  }
  assert.deepEqual(ran, ['generate_assets', 'generate_frames', 'generate_video'])
})

test('等待 GPU 时暂停会取消等待，即使刚好拿到资源也不会提交；恢复后只执行一次', async () => {
  const hold = gate()
  const entered = gate()
  let calls = 0
  const { queue, args, host, a } = setup(async (p) => {
    calls++
    return p
  })
  a.mediaAgents!.video = { provider: 'comfyui' }
  let waiting: AbortSignal | undefined
  host.withGpu = async (id, signal, work) => {
    assert.equal(id, args.projectId)
    waiting = signal
    entered.open()
    await hold.promise
    return work()
  }
  const job = (await queue.call('generate_video', args)) as JobView
  await entered.promise
  await queue.call('pause_job', { jobId: job.jobId })
  assert.equal(waiting?.aborted, true)
  hold.open()
  await finish(queue, job.jobId, 'paused')
  assert.equal(calls, 0)
  await queue.call('resume_job', { jobId: job.jobId })
  await finish(queue, job.jobId, 'completed')
  assert.equal(calls, 1)
})

test('GPU 包装仅用于本机制作阶段，已开始的工作仍等检查点再暂停', async () => {
  const hold = gate()
  const entered = gate()
  const order: string[] = []
  let reserved = false
  const { queue, args, host, a } = setup(async (p, ctx) => {
    order.push(ctx.request.action + (reserved ? ' gpu' : ''))
    if (ctx.request.action === 'generate_assets' && !ctx.done('first')) {
      entered.open()
      await hold.promise
      ctx.signal.throwIfAborted()
      await ctx.checkpoint(p, 'first', '第一张')
    }
    return p
  })
  a.mediaAgents = { image: { provider: 'comfyui' }, video: { provider: 'comfyui' } }
  host.withGpu = async (_id, _signal, work) => {
    reserved = true
    try {
      return await work()
    } finally {
      reserved = false
    }
  }
  const job = (await queue.call('auto_direct', args)) as JobView
  await entered.promise
  await queue.call('pause_job', { jobId: job.jobId })
  hold.open()
  const paused = await finish(queue, job.jobId, 'paused')
  assert.equal(reserved, false)
  assert.deepEqual(paused.keys, ['generate_assets:first'])
  await queue.call('resume_job', { jobId: job.jobId })
  await finish(queue, job.jobId, 'completed')
  assert.deepEqual(order, [
    'generate_assets gpu',
    'generate_assets gpu',
    'generate_voice gpu',
    'generate_frames gpu',
    'generate_video gpu',
    'generate_audio',
    'export_episode',
  ])
})

test('暂停后多次更改项目名可以继续，保留检查点', async () => {
  const hold = gate()
  const entered = gate()
  const completed: string[] = []
  const { queue, args, host, a } = setup(async (p, ctx) => {
    if (!ctx.done('first')) {
      entered.open()
      await hold.promise
      completed.push(p.title)
      await ctx.checkpoint(p, 'first', '第一镜')
    }
    completed.push(p.title)
    return p
  })
  const job = (await queue.call('generate_video', args)) as JobView
  await entered.promise
  const lookup = { jobId: job.jobId }
  await queue.call('pause_job', lookup)
  hold.open()
  await finish(queue, job.jobId, 'paused')
  const rename = { projectId: a.id, title: '改名后' }
  await queue.call('update_project', rename)
  await queue.call('update_project', { ...rename, title: '改名两次后' })
  await queue.call('resume_job', lookup)
  await finish(queue, job.jobId, 'completed')
  assert.deepEqual(completed, [a.title, '改名两次后'])
  assert.equal(host.projects().find((p) => p.id === a.id)?.title, '改名两次后')
})

test('改变其他输入后再改名仍拒绝原任务续作', async () => {
  const { queue, args, host, a } = setup(async () => {
    throw Error('未完成')
  })
  const job = (await queue.call('generate_video', args)) as JobView
  await finish(queue, job.jobId, 'blocked')
  await queue.call('update_project', { projectId: a.id, title: '同时改画幅', ratio: '16:9' })
  await queue.call('update_project', { projectId: a.id, title: '再次改名' })
  const restarted = new WorkflowQueue(host)
  restarted.configure(write)
  await assert.rejects(restarted.call('resume_job', { jobId: job.jobId }), /更改/)
  await assert.rejects(queue.call('resume_job', { jobId: job.jobId }), /更改/)
})

test('项目更新后拒绝用旧结果覆盖或续跑，编辑中禁止新任务', async () => {
  const hold = gate(),
    entered = gate()
  const { queue, args, a, projects, host } = setup(async (p, ctx) => {
    entered.open()
    await hold.promise
    await ctx.checkpoint({ ...p, title: '不应保存' }, 'first', '第一镜')
    return p
  })
  const job = (await queue.call('generate_video', args)) as JobView
  await entered.promise
  projects.set(a.id, { ...a, title: '保留手工修改', updated: a.updated + 1 })
  hold.open()
  await finish(queue, job.jobId, 'blocked')
  assert.equal(projects.get(a.id)?.title, '保留手工修改')
  assert.equal((await status(queue, job.jobId)).checkpoints, 0)
  await assert.rejects(queue.call('resume_job', { jobId: job.jobId }), /更改|更新|版本/)
  host.busy = () => true
  await assert.rejects(queue.call('generate_video', { ...args, requestId: 'new-id' }), /保存|编辑/)
})

test('收回共享后在安全点暂停任务，后续镜头和其他排队任务均不执行', async () => {
  const hold = gate(),
    entered = gate()
  const calls: string[] = []
  const { queue, args, b } = setup(async (p, ctx) => {
    calls.push(ctx.request.requestId)
    entered.open()
    await hold.promise
    await ctx.checkpoint(p, 'first', '第一镜')
    assert.fail('收回权限后不能继续')
  })
  const running = (await queue.call('generate_video', args)) as JobView
  await entered.promise
  const next = (await queue.call('generate_video', {
    ...args,
    projectId: b.id,
    requestId: 'other',
  })) as JobView
  queue.configure(disabledAccess)
  hold.open()
  await finish(queue, running.jobId, 'paused')
  await finish(queue, next.jobId, 'paused')
  assert.deepEqual(calls, ['job-a'])
})

test('自动导演遇到明确不通过的镜头中止导出，保留前面各阶段的结果', async () => {
  const actions: string[] = []
  const { queue, a, args } = setup(async (p, ctx) => {
    actions.push(ctx.request.action)
    return p
  })
  a.episodes[0].shots[0].takeState = 'rejected'
  const job = (await queue.call('auto_direct', args)) as JobView
  await finish(queue, job.jobId, 'blocked')
  assert.ok(actions.includes('generate_video'))
  assert.ok(!actions.includes('export_episode'))
  assert.match((await status(queue, job.jobId)).error!, /未通过|拒绝/)
})

test('MCP create_project 持久化每集目标时长，并在列表、详情与计划中返回目标与当前总秒数', async () => {
  const { queue, projects } = setup()
  queue.configure({ ...write, scope: 'new' })
  const created = (await queue.call('create_project', {
    title: '第 404 号柜',
    idea: '地铁末班车后的失物招领处',
    episodes: 10,
    episodeMinutes: 3,
    style: presets[3].name,
    requestId: 'locker-404',
  })) as { projectId: string; episodeMinutes: number; targetSeconds: number }
  assert.equal(created.episodeMinutes, 3)
  assert.equal(created.targetSeconds, 180)
  assert.equal(projects.get(created.projectId)?.episodeMinutes, 3)
  await assert.rejects(
    queue.call('create_project', {
      title: '第 404 号柜',
      idea: '地铁末班车后的失物招领处',
      episodes: 10,
      episodeMinutes: 5,
      style: presets[3].name,
      requestId: 'locker-404',
    }),
    /requestId/,
  )
  const detail = (await queue.call('get_project', { projectId: created.projectId })) as {
    episodeMinutes: number
    targetSeconds: number
    chapters: { seconds: number }[]
  }
  assert.equal(detail.episodeMinutes, 3)
  assert.equal(detail.targetSeconds, 180)
  assert.equal(detail.chapters.length, 10)
  assert.equal(detail.chapters[0].seconds, 0)
  const plan = (await queue.call('plan_episode', { projectId: created.projectId, episode: 1 })) as {
    episodeMinutes: number
    targetSeconds: number
    currentSeconds: number
  }
  assert.equal(plan.episodeMinutes, 3)
  assert.equal(plan.targetSeconds, 180)
  assert.equal(plan.currentSeconds, 0)
})

test('MCP 状态查询、启动本机服务、取消待找回任务以及修改工程与分镜均遵守权限与防丢片规则', async () => {
  const { queue, host, a, projects } = setup()
  let started: string[] = []
  host.refreshConnections = async () =>
    ({
      providers: { antigravity: { ready: true, detail: 'ok' } },
      media: {
        frameInspector: true,
        antigravityImage: true,
        codexImage: false,
        comfyui: {
          ready: true,
          port: 8188,
          canStart: false,
          canStartH3: true,
          detail: '本机端口 8188',
          videos: { 'minimax-h3-i2v-int8': { ready: true, port: 8191, detail: 'H3 就绪' } },
        },
      },
    }) as never
  host.startLocalService = async (service) => {
    started.push(service)
    return host.refreshConnections!()
  }
  host.cancelPending = async () => ({ state: 'done', detail: '已完成' })

  // Read-only allows get_studio_status, blocks writes.
  queue.configure({ ...disabledAccess, scope: a.id })
  const st = (await queue.call('get_studio_status', {})) as {
    media: { frameInspector: boolean; comfyui: { port: number; canStartH3: boolean } }
  }
  assert.equal(st.media.frameInspector, true)
  assert.equal(st.media.comfyui.port, 8188)
  assert.equal(st.media.comfyui.canStartH3, true)
  await assert.rejects(queue.call('start_local_service', { service: 'h3' }), /只读/)
  await assert.rejects(queue.call('cancel_pending_video', { projectId: a.id, episode: 1, shot: 1 }), /只读/)
  await assert.rejects(queue.call('update_project', { projectId: a.id, title: '新标题' }), /只读/)
  await assert.rejects(queue.call('update_shot', { projectId: a.id, episode: 1, shot: 1, seconds: 4 }), /只读/)

  // Write permission enables service startup, pending recovery guard, and metadata updates.
  queue.configure({ ...write, scope: a.id })
  const svc = (await queue.call('start_local_service', { service: 'h3' })) as { ready: boolean }
  assert.equal(svc.ready, true)
  assert.deepEqual(started, ['h3'])

  // Inject a pendingRun onto shot 1: when receipt is already done, cancel_pending_video must NOT clear it!
  const withPending = structuredClone(projects.get(a.id)!)
  withPending.episodes[0].shots[0].pendingRun = {
    id: '00000000-0000-0000-0000-000000000001',
    seed: 1,
    model: 'minimax-h3-i2v-int8',
    resolution: '576p',
    prompt: 'test',
    created: Date.now(),
    attempt: 0,
    inputKey: 'k',
    vision: false,
    director: 'demo',
    autoTiming: false,
    performance: { duration: 3, lines: [], speech: [], cues: [] } as never,
    dialogue: '',
    ratio: '9:16',
    seconds: 3,
  }
  projects.set(a.id, withPending)
  await assert.rejects(
    queue.call('update_shot', { projectId: a.id, episode: 1, shot: 1, seconds: 4 }),
    /待找回/,
  )
  const kept = (await queue.call('cancel_pending_video', { projectId: a.id, episode: 1, shot: 1 })) as {
    cleared: boolean
    state: string
  }
  assert.equal(kept.cleared, false)
  assert.equal(kept.state, 'done')
  assert.ok(projects.get(a.id)!.episodes[0].shots[0].pendingRun)

  const target = { projectId: a.id, episode: 1, shot: 1 }
  for (const state of ['unknown', 'pending']) {
    host.cancelPending = async () => ({ state, detail: state })
    const result = (await queue.call('cancel_pending_video', target)) as { cleared: boolean }
    assert.equal(result.cleared, false)
    assert.ok(projects.get(a.id)!.episodes[0].shots[0].pendingRun)
  }
  host.cancelPending = async () => {
    throw Error('超时')
  }
  await assert.rejects(queue.call('cancel_pending_video', target), /超时/)
  assert.ok(projects.get(a.id)!.episodes[0].shots[0].pendingRun)
  host.cancelPending = undefined
  await assert.rejects(queue.call('cancel_pending_video', target), /保留/)

  // An unrelated edit completed while the renderer was confirming cancellation.
  host.cancelPending = async () => {
    const p = projects.get(a.id)!
    projects.set(a.id, { ...p, title: '手动改名', updated: p.updated + 1 })
    return { state: 'cancelled', detail: '已取消' }
  }
  const cleared = (await queue.call('cancel_pending_video', target)) as { cleared: boolean }
  assert.equal(cleared.cleared, true)
  assert.equal(projects.get(a.id)!.title, '手动改名')
  assert.equal(projects.get(a.id)!.episodes[0].shots[0].pendingRun, undefined)

  // update_project & update_shot persist cleanly and mark outdated flags on existing media.
  const proj = (await queue.call('update_project', {
    projectId: a.id,
    title: '森之小餐厅',
    episodeMinutes: 2.6,
  })) as { title: string; episodeMinutes: number }
  assert.equal(proj.title, '森之小餐厅')
  assert.equal(proj.episodeMinutes, 2.6)

  const shotOut = (await queue.call('update_shot', {
    projectId: a.id,
    episode: 1,
    shot: 1,
    camera: '中景，平视固定',
    description: '芽衣缓步入林',
    seconds: 4,
    tier: 'premium',
    beatCue: '0.6s 落拍',
    transition: '平滑硬切',
  })) as { seconds: number; tier: string; framesOutdated: boolean; videoOutdated: boolean }
  assert.equal(shotOut.seconds, 4)
  assert.equal(shotOut.tier, 'premium')
  assert.equal(shotOut.framesOutdated, true)
  assert.equal(shotOut.videoOutdated, true)

  // Never clear a different receipt attached to the same shot in the meantime.
  projects.set(a.id, withPending)
  const replacement = structuredClone(withPending)
  replacement.episodes[0].shots[0].pendingRun!.id = '00000000-0000-0000-0000-000000000002'
  replacement.updated++
  host.cancelPending = async () => {
    projects.set(a.id, replacement)
    return { state: 'cancelled', detail: '已取消' }
  }
  await assert.rejects(queue.call('cancel_pending_video', target), /更改/)
  assert.equal(projects.get(a.id), replacement)
})
