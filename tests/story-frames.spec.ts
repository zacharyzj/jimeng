import { expect, test, type Page } from '@playwright/test'
import { testVideo } from './videoFixture.ts'

async function savedFrames(page: Page) {
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  return page.evaluate(async () => {
    const id = sessionStorage.getItem('lastProject')
    if (!id) throw Error('未找到测试项目')
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('muxu-studio')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      const project = await new Promise<{ episodes: { shots: { firstFrame?: Blob; keyFrame?: Blob }[] }[] }>(
        (resolve, reject) => {
          const request = db.transaction('projects').objectStore('projects').get(id)
          request.onsuccess = () => resolve(request.result)
          request.onerror = () => reject(request.error)
        },
      )
      return project.episodes[0].shots.map(({ firstFrame, keyFrame }) =>
        [firstFrame, keyFrame].map((image) => (image instanceof Blob ? image.type : typeof image)),
      )
    } finally {
      db.close()
    }
  })
}

test('已有分镜仅补当前镜头的首帧和动作关键帧，重开后 Wan 直接使用首帧', async ({ page }) => {
  const wan = { provider: 'comfyui', model: 'wan2.2-ti2v-5b', resolution: '480p' }
  const status = {
    providers: { codex: { ready: true, cli: true }, deepseek: { ready: false }, gemini: { ready: false } },
    models: {},
    keys: {},
    media: {
      codexImage: true,
      comfyui: {
        ready: true,
        detail: 'Wan 可用',
        port: 8188,
        model: wan.model,
        images: { 'flux-2-klein-4b': { ready: false, detail: '未安装 Klein' } },
      },
    },
  }
  const { frames, video } = testVideo()
  const localChecks: unknown[] = []
  const calls: { path: string; provider: string; prompt: string; refs: { data: string }[] }[] = []
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: status } })
    if (path === '/api/face-match') {
      localChecks.push(route.request().postDataJSON())
      return route.fulfill({ json: { value: { faces: [] } } })
    }
    calls.push({ path, ...route.request().postDataJSON() })
    if (path === '/api/image') return route.fulfill({ json: { value: frames[calls.length - 1] } })
    if (path === '/api/video') return route.fulfill({ json: { value: video } })
    return route.abort()
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const strip = page.locator('.pr-strip button')
  const first = page.getByAltText('专用首帧', { exact: true })
  const key = page.getByAltText('动作关键帧', { exact: true })
  const expectFrames = async () => {
    await expect(first).toHaveAttribute('src', frames[0])
    await expect(key).toHaveAttribute('src', frames[1])
  }
  const action = '林晚挥手告别。'
  await page.goto('/')
  await button('本地工作区').waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ 林晚走向码头。\n△ ' + action)
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await page.getByRole('button', { name: /^补齐形象与场景图/ }).click()
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(2)
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await expect(strip).toHaveCount(2)
  await strip.nth(1).click()
  await click('助手分工')
  await page.getByLabel('图片生成', { exact: true }).selectOption('codex')
  await click('完成')

  const empty = ['undefined', 'undefined']
  expect(await savedFrames(page)).toEqual([empty, empty])
  await expect(first).toHaveCount(0)
  await expect(key).toHaveCount(0)
  await click('补齐本镜画面')
  const dialog = page.getByRole('dialog', { name: '确认生成分镜画面' })
  await expect(dialog).toBeVisible()
  expect(calls).toHaveLength(0)
  await dialog.getByRole('button', { name: '生成 2 张', exact: true }).click()
  await expectFrames()
  await expect(button('停止')).toHaveCount(0)
  expect(calls).toMatchObject([
    { path: '/api/image', provider: 'codex', prompt: expect.stringContaining(action) },
    { path: '/api/image', provider: 'codex', prompt: expect.stringContaining(action) },
  ])
  expect(localChecks.length).toBeGreaterThan(0)
  for (const check of localChecks)
    expect(check).toMatchObject({
      frame: expect.stringMatching(/^data:image\/jpeg;base64,/),
      names: [],
      cast: [],
      references: [],
      description: '',
    })
  expect(calls[0].prompt).toContain('首帧')
  expect(calls[1].prompt).toContain('关键帧')
  expect(calls[1].refs[0]).toMatchObject({ data: frames[0] })
  expect(await savedFrames(page)).toEqual([empty, ['image/png', 'image/png']])

  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await strip.nth(1).click()
  await expectFrames()
  await click('生成视频')
  const confirm = page.getByRole('dialog', { name: '确认生成视频' })
  expect(calls).toHaveLength(2)
  await confirm.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96, { timeout: 20_000 })
  await expect(button('停止')).toHaveCount(0, { timeout: 20_000 })
  expect(calls).toHaveLength(3)
  expect(calls[2]).toMatchObject({ path: '/api/video', ...wan, refs: [{ data: frames[0] }] })
  await expectFrames()
})

test('生成分镜时同步请求两张画面，关键帧失败后只补缺图，不重画首帧或生成视频', async ({ page }) => {
  const status = {
    providers: { codex: { ready: true, cli: true }, deepseek: { ready: false }, gemini: { ready: false } },
    models: {},
    keys: {},
    media: { codexImage: true },
  }
  const { frames } = testVideo()
  const calls: { path: string; provider: string; prompt: string; refs: { data: string }[] }[] = []
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: status } })
    calls.push({ path, ...route.request().postDataJSON() })
    if (path !== '/api/image') return route.abort()
    if (calls.length === 2) return route.fulfill({ status: 503, json: { error: '模拟关键帧生成失败' } })
    return route.fulfill({ json: { value: calls.length === 1 ? frames[0] : frames[1] } })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const sync = { name: '同步生成首帧和关键帧', exact: true }
  await page.goto('/')
  await button('本地工作区').waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ 林晚挥手告别。')
  await click('进入画布')
  await click('分析剧本')
  await page.getByLabel('图片生成', { exact: true }).selectOption('codex')
  await click('确认形式')
  await click('制作分镜')
  await page.getByRole('checkbox', sync).check()
  await click('生成第 1 集分镜')
  const confirm = page.getByRole('dialog', { name: '确认制作' })
  await expect(confirm.getByRole('checkbox', sync)).toBeChecked()
  expect(calls).toHaveLength(0)
  await confirm.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect(page.locator('.feed')).toContainText('模拟关键帧生成失败')
  await expect(button('停止')).toHaveCount(0)
  const image = { path: '/api/image', provider: 'codex' }
  expect(calls).toMatchObject([
    { ...image, prompt: expect.stringContaining('首帧') },
    { ...image, prompt: expect.stringContaining('关键帧') },
  ])
  expect(calls[1].refs[0].data).toBe(frames[0])
  expect(await savedFrames(page)).toEqual([['image/png', 'undefined']])

  await click('补齐全部画面')
  const retry = page.getByRole('dialog', { name: '确认生成分镜画面' })
  await expect(retry).toContainText('首帧 0 张 · 关键帧 1 张')
  await retry.getByRole('button', { name: '生成 1 张', exact: true }).click()
  await expect(page.locator('.pr-episode')).toContainText('首帧 1 / 1 · 关键帧 1 / 1')
  await expect(button('停止')).toHaveCount(0)
  await click('编辑分镜')
  await expect(page.getByAltText('专用首帧', { exact: true })).toHaveAttribute('src', frames[0])
  await expect(page.getByAltText('动作关键帧', { exact: true })).toHaveAttribute('src', frames[1])
  expect(calls).toHaveLength(3)
  expect(calls[2]).toMatchObject({ ...image, prompt: calls[1].prompt })
  expect(calls[2].refs[0].data).toBe(frames[0])
})
