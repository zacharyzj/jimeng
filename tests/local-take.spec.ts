import { expect, test, type Page } from '@playwright/test'
import type { Project } from '../src/types.ts'
import { testVideo } from './videoFixture.ts'

const model = 'wan2.2-ti2v-5b'
const seed = 314159
const status = {
  providers: { codex: { ready: true, cli: true }, deepseek: { ready: false }, gemini: { ready: false } },
  catalog: { codex: [{ id: 'director-pro', label: 'Director Pro', efforts: ['low', 'high'] }] },
  keys: {},
  models: {},
  media: {
    comfyui: {
      ready: true,
      port: 8188,
      model,
      detail: 'Wan 可用',
      localRuns: true,
      videos: { [model]: { ready: true, port: 8188, detail: '5B 可用' } },
      images: { 'flux-2-klein-4b': { ready: true, port: 8188, detail: 'Klein 可用' } },
    },
  },
}

// Read the committed project at the HTTP boundary, not the React state after a render.
async function stored(page: Page) {
  return page.evaluate(async () => {
    const id = sessionStorage.getItem('lastProject')
    if (!id) throw Error('未找到测试项目')
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('muxu-studio')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      const project = await new Promise<Project>((resolve, reject) => {
        const request = db.transaction('projects').objectStore('projects').get(id)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const shot = project.episodes[0].shots[0]
      const pending = shot.pendingRun
      return {
        pending: pending && {
          id: pending.id,
          seed: pending.seed,
          prompt: pending.prompt,
          inputKey: pending.inputKey,
          attempt: pending.attempt,
          parent: pending.parent,
        },
        hasVideo: shot.video instanceof Blob && shot.video.size > 0,
        take: shot.renderRun?.id,
        fingerprint: shot.renderRun?.recipe?.fingerprint,
        history: shot.takeHistory?.map((t) => t.id),
        state: shot.takeState,
        alternate: shot.alternative?.renderRun?.id,
      }
    } finally {
      db.close()
    }
  })
}
type Saved = Awaited<ReturnType<typeof stored>>
type Request = {
  localRun: { id: string; seed: number }
  model: string
  provider: string
  prompt: string
  refs: { data: string }[]
}

async function studio(page: Page, disconnected: boolean) {
  test.setTimeout(90000)
  page.setDefaultTimeout(15000)
  const { frame, video } = testVideo()
  const requests: Request[] = []
  const beforePost: Saved[] = []
  const beforeAck: Saved[] = []
  const checks: { id: string; action: string }[] = []
  const count = { images: 0, plans: 0, reviews: 0 }
  let ready = !disconnected
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const result = (value: unknown) => route.fulfill({ json: { value } })
    if (path === '/api/status') return result(status)
    if (path === '/api/image') {
      count.images++
      return result(frame)
    }
    if (path === '/api/text') {
      if (route.request().postDataJSON().directorReview) {
        count.reviews++
        return result(
          JSON.stringify(
            disconnected
              ? { verdict: 'pass', issueKind: '', summary: '动作完整。', issues: [], suggestion: '' }
              : {
                  verdict: 'reject',
                  issueKind: 'action',
                  summary: '缺少挥手动作。',
                  issues: ['手臂没有抬起。'],
                  suggestion: '明确起落动作。',
                },
          ),
        )
      }
      count.plans++
      return result(
        JSON.stringify({
          frame: 'Lin waits at the pier.',
          motion: 'She raises her right arm and waves twice.',
        }),
      )
    }
    if (path === '/api/video') {
      beforePost.push(await stored(page))
      requests.push(route.request().postDataJSON())
      if (disconnected) return route.abort('connectionreset')
      return result(video)
    }
    if (path === '/api/local-video-status') {
      const { id, action } = route.request().postDataJSON()
      checks.push({ id, action })
      if (action === 'ack') beforeAck.push(await stored(page))
      if (!requests.some((r) => r.localRun?.id === id))
        return result({ id, state: 'missing', detail: '未知任务' })
      if (!ready) return result({ id, state: 'pending', detail: '本机仍在渲染' })
      return result({
        id,
        state: 'done',
        detail: '可取回',
        recipe: { fingerprint: 'fixture-' + id, workflowHash: 'workflow', inputs: {} },
        video: action === 'fetch' ? video : undefined,
      })
    }
    return route.abort()
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  await page.goto('/')
  await button('本地工作区').waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await field('剧本原文').fill(
    '第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ 林晚挥手告别。\n△ 林晚敲响舱门。',
  )
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('助手分工')
  await field('分镜导演').selectOption('codex')
  await field('分镜导演模型').selectOption('director-pro')
  await field('视频生成').selectOption('comfyui')
  await field('视频生成模型').selectOption(model)
  await click('完成')
  await page.locator('.pr-strip button').first().click()
  await click('生成视频')
  const modal = page.getByRole('dialog', { name: '确认生成视频' })
  await modal.getByLabel('本机种子').selectOption('fixed')
  await modal.getByLabel('指定种子').fill(String(seed))
  await expect(modal.getByRole('checkbox', { name: /导演看图复核/ })).toBeChecked()
  await expect(modal.getByRole('checkbox', { name: /最多返工一次/ })).toBeChecked()
  await modal.getByLabel('导演检查首帧').uncheck()
  await modal.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect.poll(() => requests.length, { timeout: 20000 }).toBeGreaterThan(0)
  const first = requests[0]
  expect(first).toMatchObject({
    model,
    provider: 'comfyui',
    localRun: { seed, id: expect.stringMatching(/^[a-f0-9-]{36}$/) },
  })
  expect(beforePost[0].pending).toMatchObject({
    ...first.localRun,
    prompt: first.prompt,
    attempt: 0,
    inputKey: expect.stringMatching(/^[a-f0-9]{64}$/),
  })
  expect(beforePost[0].hasVideo).toBe(false)
  return {
    requests,
    beforePost,
    beforeAck,
    checks,
    count,
    button,
    click,
    complete: () => {
      ready = true
    },
  }
}

test('本机断联后刷新，从已提交的任务找回原视频，工程写入后才释放缓存', async ({ page }) => {
  const { requests, beforeAck, checks, count, button, click, complete } = await studio(page, true)
  const id = requests[0].localRun.id
  await expect(button('找回并复核')).toBeDisabled()
  await click('重新拆分本集')
  await expect(page.getByText('请先处理本集待找回的镜头，再重新拆分。')).toBeVisible()
  await click('多窗口制作')
  await click('打开分集')
  await expect(button('拆分镜')).toBeDisabled()
  await click('返回画布')
  expect((await stored(page)).pending?.id).toBe(id)
  expect(checks).toContainEqual({ id, action: 'status' })
  expect(beforeAck).toHaveLength(0)
  complete()
  await page.reload()
  await expect(button('找回并复核')).toBeEnabled()
  await click('找回并复核')
  await expect.poll(() => beforeAck.length, { timeout: 25000 }).toBe(1)
  await expect(button('停止')).toHaveCount(0)
  expect(beforeAck[0]).toMatchObject({
    hasVideo: true,
    take: id,
    history: [id],
    fingerprint: 'fixture-' + id,
  })
  expect(beforeAck[0].pending).toBeUndefined()
  expect(requests).toHaveLength(1)
  expect(checks.filter((c) => c.action !== 'status')).toEqual([
    { id, action: 'fetch' },
    { id, action: 'ack' },
  ])
  expect(count).toEqual({ images: 1, plans: 1, reviews: 1 })
  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await page.locator('.pr-strip button').first().click()
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96)
  await expect(button('找回并复核')).toHaveCount(0)
  expect(requests).toHaveLength(1)
})

test('取消原任务断联时仍保留编号，取消途中完成的成片可直接找回', async ({ page }) => {
  const { requests, button, click, complete, beforeAck } = await studio(page, true)
  const id = requests[0].localRun.id
  await expect(button('放弃原任务')).toBeVisible()
  let attempts = 0
  await page.route('**/api/local-video-status', (route) => {
    if (route.request().postDataJSON().action !== 'cancel') return route.fallback()
    if (++attempts === 1) return route.abort('connectionreset')
    complete()
    return route.fallback()
  })
  await click('放弃原任务')
  await expect(page.getByText(/未能确认取消结果/)).toBeVisible()
  expect((await stored(page)).pending?.id).toBe(id)
  await click('放弃原任务')
  await expect(button('找回并复核')).toBeEnabled()
  expect((await stored(page)).pending?.id).toBe(id)
  await click('找回并复核')
  await expect.poll(() => beforeAck.length).toBe(1)
  expect(beforeAck[0].take).toBe(id)
  expect(requests).toHaveLength(1)
})

test('导演连续两次判定动作失败，原镜头只用同一种子和首帧返工一次', async ({ page }) => {
  const { requests, beforePost, beforeAck, checks, count, button } = await studio(page, false)
  await expect.poll(() => beforeAck.length, { timeout: 35000 }).toBe(2)
  await expect(button('停止')).toHaveCount(0)
  expect(requests).toHaveLength(2)
  const [first, second] = requests
  const ids = requests.map((r) => r.localRun.id)
  expect(ids[1]).not.toBe(ids[0])
  expect(second.localRun.seed).toBe(seed)
  expect(second.refs).toEqual(first.refs)
  expect(second.prompt).toContain(first.prompt)
  expect(second.prompt).not.toBe(first.prompt)
  expect(beforePost[1]).toMatchObject({
    hasVideo: true,
    take: ids[0],
    pending: { ...second.localRun, attempt: 1, parent: ids[0], prompt: second.prompt },
  })
  expect(count).toEqual({ images: 1, plans: 1, reviews: 2 })
  expect(
    checks
      .filter((c) => c.action === 'ack')
      .map((c) => c.id)
      .sort(),
  ).toEqual([...ids].sort())
  for (const saved of beforeAck) {
    expect(saved.pending).toBeUndefined()
    expect(saved).toMatchObject({ hasVideo: true, history: ids, state: 'rejected' })
    expect([saved.take, saved.alternate].sort()).toEqual([...ids].sort())
  }
})
