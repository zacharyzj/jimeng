import { testVideo } from './videoFixture.ts'
import { test, expect, type Page, type Route } from '@playwright/test'

const actions = ['林晚走向码头。', '林晚挥手告别。', '林晚敲响舱门。', '林晚走进船舱。']
const script = [
  `第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ ${actions[0]}\n△ ${actions[1]}`,
  `第 2 集 登船\n场2-1 日 内 船舱\n出场人物：林晚（雨衣）\n△ ${actions[2]}\n△ ${actions[3]}`,
]
const wan = { provider: 'comfyui', model: 'wan2.2-ti2v-5b', resolution: '480p' }
const klein = { provider: 'comfyui', model: 'flux-2-klein-4b' }
type Render = { path: string; prompt: string; refs: { data: string }[] }

async function project(page: Page, episodes: number) {
  const state = {
    providers: { codex: { ready: false }, deepseek: { ready: false }, gemini: { ready: false } },
    keys: {},
    models: {},
    media: {
      comfyui: {
        ready: true,
        detail: 'Wan 可用',
        port: 8188,
        model: wan.model,
        images: { [klein.model]: { ready: true, port: 8188, detail: 'Klein 可用' } },
      },
    },
  }
  const { frames, video } = testVideo()
  const calls: Render[] = []
  let image = 0
  let failure = ''
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: state } })
    if (path !== '/api/image' && path !== '/api/video') return route.abort()
    calls.push({ path, ...route.request().postDataJSON() })
    if (path === '/api/image') return route.fulfill({ json: { value: frames[image++ % frames.length] } })
    if (failure) {
      const error = failure
      failure = ''
      return route.fulfill({ status: 503, json: { error } })
    }
    return route.fulfill({ json: { value: video } })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  await page.goto('/')
  await button('本地工作区').waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await page.getByLabel('剧本原文').fill(script.slice(0, episodes).join('\n'))
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await page.getByRole('button', { name: /^补齐形象与场景图/ }).click()
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(episodes + 1)
  await click('制作分镜')
  if (episodes > 1) {
    await click('补齐全部分镜')
    await click('确认生成')
  } else await click('生成第 1 集分镜')
  await expect(button('编辑分镜')).toHaveCount(episodes)
  await button('编辑分镜').first().click()
  const strip = page.locator('.pr-strip button')
  await expect(strip).toHaveCount(2)
  const dialog = page.getByRole('dialog', { name: '确认生成视频' })
  const player = page.locator('.pr-player video')
  const videos = () => calls.filter((call) => call.path === '/api/video')
  async function confirm(count: number) {
    await dialog.getByRole('button', { name: '确认生成' }).click()
    await expect.poll(() => videos().length).toBe(count)
    await expect(button('停止')).toHaveCount(0)
    await expect(dialog).toHaveCount(0)
  }
  async function switchVideo(provider: 'demo' | 'comfyui') {
    await click('助手分工')
    await page.getByLabel('视频生成', { exact: true }).selectOption(provider)
    await click('完成')
  }
  return {
    calls,
    frames,
    videos,
    click,
    dialog,
    confirm,
    strip,
    player,
    switchVideo,
    failNext: (text: string) => {
      failure = text
    },
  }
}

test('Wan 按镜头、按集、全部生成只补空缺，每镜用 Klein 合成独立首帧', async ({ page }) => {
  const { calls, frames, videos, click, dialog, confirm, strip, player } = await project(page, 2)
  await strip.nth(1).click()
  await click('批量生成视频')
  await expect(dialog.getByLabel('生成集数')).toHaveValue('1')
  await dialog.getByRole('button', { name: '按镜头生成' }).click()
  await expect(dialog.getByLabel('镜头 1', { exact: true })).not.toBeChecked()
  await expect(dialog.getByLabel('镜头 2', { exact: true })).toBeChecked()
  expect(calls).toHaveLength(0)
  await confirm(1)
  await expect(player).toHaveJSProperty('videoWidth', 96)
  expect(videos()[0].prompt).toContain(actions[1])

  await click('批量生成视频')
  await dialog.getByRole('button', { name: '按集生成' }).click()
  await dialog.getByLabel('生成集数').selectOption('1')
  await expect(dialog.getByLabel('补齐缺失视频')).toBeChecked()
  await expect(dialog.getByLabel('替换离线预演')).toBeChecked()
  await dialog.getByLabel('补齐缺失视频').uncheck()
  await expect(dialog.getByRole('button', { name: '确认生成' })).toBeDisabled()
  await dialog.getByLabel('补齐缺失视频').check()
  expect(calls).toHaveLength(2)
  await confirm(2)
  expect(videos()[1].prompt).toContain(actions[0])

  await page.getByTitle('返回分镜列表').click()
  await click('批量生成视频')
  await dialog.getByRole('button', { name: '全部生成' }).click()
  expect(calls).toHaveLength(4)
  await confirm(4)
  expect(calls).toHaveLength(8)
  for (const [i, action] of [actions[1], actions[0], actions[2], actions[3]].entries()) {
    const first = calls[2 * i]
    const clip = calls[2 * i + 1]
    expect(first).toMatchObject({ path: '/api/image', ...klein })
    expect(first.prompt).toContain(action)
    expect(first.refs).toHaveLength(2)
    expect(clip).toMatchObject({ path: '/api/video', ...wan, refs: [{ type: 'image', data: frames[i] }] })
    expect(clip.prompt).toContain(action)
  }
})

test('跨集制作时能从空镜开始预览已有视频，后续任务不切走正在查看的镜头', async ({ page }) => {
  const { click, dialog, confirm, strip, player, videos } = await project(page, 2)
  await strip.nth(1).click()
  await click('生成视频')
  await confirm(1)

  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(
    '**/api/video',
    async (route) => {
      await pending
      await route.fallback()
    },
    { times: 1 },
  )
  await click('批量生成视频')
  await dialog.getByRole('button', { name: '全部生成' }).click()
  const started = page.waitForRequest('**/api/video')
  await click('确认生成')
  await started
  const episode = page.getByLabel('选择分集')
  try {
    await click('剪辑')
    await episode.selectOption('1')
    await expect(page.getByText('尚未生成镜头视频')).toBeVisible()
    await episode.selectOption('0')
    await expect(strip.first()).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: '导出本集' })).toBeDisabled()
    await click('连播已生成镜头')
    await expect(strip.nth(1)).toHaveAttribute('aria-pressed', 'true')
    await expect(player).toHaveJSProperty('paused', false)
  } finally {
    release()
  }
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0)
  expect(videos()).toHaveLength(4)
  await expect(episode).toHaveValue('0')
  await expect(strip.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: '导出本集' })).toBeEnabled()
})

test('未完成整集时按剪辑顺序连播，跳过中间的空镜并在末镜停止', async ({ page }) => {
  const { click, confirm, strip, player } = await project(page, 1)
  await click('生成视频')
  await confirm(1)
  await click('添加镜头')
  await page.getByLabel('画面与动作').fill('林晚放下手。')
  await click('保存镜头')
  await click('生成视频')
  await confirm(2)
  await click('剪辑')
  await click('连播已生成镜头')
  await expect(strip.first()).toHaveAttribute('aria-pressed', 'true')
  await expect(player).toHaveJSProperty('paused', false)
  await expect(strip.nth(2)).toHaveAttribute('aria-pressed', 'true', { timeout: 8000 })
  await expect(player).toHaveJSProperty('paused', false)
  await expect(page.getByRole('button', { name: '连播已生成镜头' })).toBeVisible({ timeout: 8000 })
  await expect(page.getByRole('button', { name: '导出本集' })).toBeDisabled()
})

test('整集替换预演时保留正式片，生成失败仍能播放原片并重试', async ({ page }) => {
  test.setTimeout(90_000)
  const { calls, videos, click, confirm, strip, player, switchVideo, failNext } = await project(page, 1)
  await switchVideo('demo')
  await click('生成本集预演')
  await click('确认预演')
  await expect(player).toHaveJSProperty('videoWidth', 540, { timeout: 30_000 })
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0, { timeout: 30_000 })
  expect(calls).toHaveLength(0)
  await switchVideo('comfyui')
  await strip.first().click()
  await click('替换为 AI 视频')
  await confirm(1)
  await expect(player).toHaveJSProperty('videoWidth', 96)
  await strip.nth(1).click()
  await expect(player).toHaveJSProperty('videoWidth', 540)
  const preview = await player.getAttribute('src')
  failNext('第二镜头渲染失败')
  await click('替换本集预演')
  await confirm(2)
  await expect(page.locator('.feed')).toContainText('第二镜头渲染失败')
  await expect(player).toHaveAttribute('src', preview!)
  await expect(player).toHaveJSProperty('videoWidth', 540)
  await click('替换本集预演')
  await confirm(3)
  expect(calls.filter((call) => call.path === '/api/image')).toHaveLength(2)
  expect(videos()[2].refs).toEqual(videos()[1].refs)
  await expect(player).toHaveJSProperty('videoWidth', 96)
  await strip.first().click()
  await expect(player).toHaveJSProperty('videoWidth', 96)
  expect(videos()[0].prompt).toContain(actions[0])
  for (const retry of videos().slice(1)) expect(retry.prompt).toContain(actions[1])
  const original = await player.getAttribute('src')
  failNext('正式片重拍失败')
  await page.locator('.pr-player').getByRole('button', { name: '重新生成' }).click()
  await confirm(4)
  await expect(page.locator('.feed')).toContainText('正式片重拍失败')
  await expect(player).toHaveAttribute('src', original!)
  await expect(player).toHaveJSProperty('videoWidth', 96)
})

test('任务中心在当前镜头完成后暂停，继续只补下一镜，收起面板不打断生成', async ({ page }) => {
  const { calls, videos, click, player } = await project(page, 1)
  const center = page.getByRole('dialog', { name: '任务中心' })
  const task = center.getByRole('article').filter({ hasText: '生成视频' })
  // Hold each response until the UI has exercised the corresponding task controls.
  const pending: Route[] = []
  await page.route('**/api/video', (route) => {
    pending.push(route)
  })
  await click('生成本集视频')
  await click('确认生成')
  await expect.poll(() => pending.length).toBe(1)
  await click('任务中心')
  await task.getByRole('button', { name: '暂停', exact: true }).click()
  await expect(task).toContainText('暂停中')
  await pending[0].fallback()
  await expect(task).toContainText('已暂停')
  await expect(task).toContainText('50%')
  await expect(player).toHaveJSProperty('videoWidth', 96)
  expect(pending).toHaveLength(1)
  expect(calls.map((c) => c.path)).toEqual(['/api/image', '/api/video'])
  await task.getByRole('button', { name: '继续', exact: true }).click()
  await expect.poll(() => pending.length).toBe(2)
  await click('收起任务中心')
  await expect(center).not.toBeVisible()
  await pending[1].fallback()
  await expect(page.locator('html')).toHaveAttribute('data-busy', 'false')
  await expect(page.locator('.pr')).toContainText('正式视频 2 / 2')
  expect(videos()).toHaveLength(2)
  expect(videos()[0].prompt).toContain(actions[0])
  expect(videos()[1].prompt).toContain(actions[1])
})

test('跨集失败后重启，从任务中心核对原批次，只提交未完成的镜头', async ({ page }) => {
  const { click, dialog, confirm, videos, failNext } = await project(page, 2)
  let submitted = 0
  await page.route('**/api/video', (route) => {
    if (++submitted === 2) failNext('测试中断')
    return route.fallback()
  })
  await click('批量生成视频')
  await dialog.getByRole('button', { name: '全部生成' }).click()
  await click('确认生成')
  await expect(page.locator('.feed')).toContainText('测试中断')
  await expect(page.locator('html')).toHaveAttribute('data-busy', 'false')
  await page.reload()
  await click('任务中心')
  await click('核对重试')
  await expect(dialog).toContainText('上次未完成的镜头')
  await expect(dialog.locator('.vb-list input:checked')).toHaveCount(3)
  expect(videos()).toHaveLength(2)
  await confirm(5)
  expect(videos().filter((v) => v.prompt.includes(actions[0]))).toHaveLength(1)
  expect(videos()[4].prompt).toContain(actions[3])
})

test('停止一集的首个 Wan 请求后不启动后续镜头，重试复用已完成的首帧', async ({ page }) => {
  const { calls, click, confirm, videos } = await project(page, 1)
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(
    '**/api/video',
    async (route) => {
      await pending
      await route.abort().catch(() => {})
    },
    { times: 1 },
  )
  await click('生成本集视频')
  const started = page.waitForRequest('**/api/video')
  await click('确认生成')
  const request = await started
  try {
    await click('停止')
  } finally {
    release()
  }
  await expect(page.locator('.feed')).toContainText('已停止')
  expect(calls.map((call) => call.path)).toEqual(['/api/image'])
  await click('生成本集视频')
  await confirm(2)
  expect(videos()[0].refs).toEqual(request.postDataJSON().refs)
  expect(calls.map((call) => call.path)).toEqual(['/api/image', '/api/video', '/api/image', '/api/video'])
})

test('旧离线项目重开后默认使用本机 Wan，全剧仅替换预演并保留正式片和空镜位', async ({ page }) => {
  test.setTimeout(90_000)
  const { calls, videos, click, dialog, confirm, strip, player, switchVideo } = await project(page, 2)
  await strip.first().click()
  await click('生成视频')
  await confirm(1)
  await expect(player).toHaveJSProperty('videoWidth', 96)
  await switchVideo('demo')
  for (const [episode, shot] of [
    [0, 1],
    [1, 0],
  ]) {
    await page.getByLabel('选择分集').selectOption(String(episode))
    await strip.nth(shot).click()
    await click('生成预演')
    await click('确认预演')
    await expect(player).toHaveJSProperty('videoWidth', 540, { timeout: 30_000 })
  }
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()

  // Keep the real preview blobs and the separate mock WebM intact. Only remove
  // the provenance fields that did not exist in the old database records.
  const sources = await page.evaluate(async () => {
    const id = sessionStorage.getItem('lastProject')
    if (!id) throw Error('未找到测试项目')
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('muxu-studio')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      return await new Promise<string[]>((resolve, reject) => {
        const tx = db.transaction('projects', 'readwrite')
        const store = tx.objectStore('projects')
        const request = store.get(id)
        const saved: string[] = []
        request.onsuccess = () => {
          const record = request.result
          if (record?.mediaAgents?.video?.provider !== 'demo' || record.videoDefaultsVersion !== 2)
            return tx.abort()
          delete record.videoDefaultsVersion
          for (const episode of record.episodes) {
            for (const shot of episode.shots) {
              saved.push(shot.video instanceof Blob ? shot.videoSource : 'missing')
              delete shot.videoSource
            }
          }
          store.put(record)
        }
        tx.oncomplete = () => resolve(saved)
        tx.onabort = () => reject(tx.error || Error('测试项目尚未保存离线预演设置'))
      })
    } finally {
      db.close()
    }
  })
  expect(sources).toEqual(['comfyui', 'demo', 'demo', 'missing'])
  await page.reload()
  await click('助手分工')
  await expect(page.getByLabel('视频生成', { exact: true })).toHaveValue(wan.provider)
  await expect(page.getByLabel('视频生成模型')).toHaveValue(wan.model)
  await expect(page.getByLabel('视频生成分辨率')).toHaveValue(wan.resolution)
  await click('完成')
  await click('分镜')
  const cards = page.locator('.pr-episode')
  await expect(cards.first()).toContainText('正式视频 1 · 离线预演 1 · 待生成 0')
  await expect(cards.nth(1)).toContainText('正式视频 0 · 离线预演 1 · 待生成 1')
  await click('批量生成视频')
  await dialog.getByRole('button', { name: '全部生成' }).click()
  await dialog.getByLabel('补齐缺失视频').uncheck()
  await expect(dialog.getByLabel('替换离线预演')).toBeChecked()
  expect(calls).toHaveLength(2)
  await confirm(3)
  expect(videos()[1].prompt).toContain(actions[1])
  expect(videos()[2].prompt).toContain(actions[2])
  await expect(cards.first()).toContainText('正式视频 2 · 离线预演 0 · 待生成 0')
  await expect(cards.nth(1)).toContainText('正式视频 1 · 离线预演 0 · 待生成 1')
})
