import { stat } from 'node:fs/promises'
import { expect, test, type Page, type Route } from '@playwright/test'
import { testVideo } from './videoFixture.ts'

async function openEditor(page: Page) {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const busy = page.locator('html')
  const center = page.getByRole('dialog', { name: '任务中心' })
  const task = center.getByRole('article').filter({
    has: page.getByRole('button', { name: '停止', exact: true }),
  })
  await page.route('**/api/**', (route) => {
    if (route.request().url().endsWith('/api/status'))
      return route.fulfill({ json: { value: { providers: {}, keys: {}, models: {} } } })
    return route.abort()
  })
  await page.goto('/')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('视频生成', { exact: true }).selectOption('demo')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 海风\n场1-1 夜 外 渡轮码头\n出场人物：林晚\n△ 林晚回头望向渡轮。\n林晚：船还没开！')
  for (const name of [
    '进入画布',
    '分析剧本',
    '确认形式',
    '制作分镜',
    '生成第 1 集分镜',
    '编辑分镜',
    '生成本集预演',
    '确认预演',
  ])
    await click(name)
  await page.getByRole('button', { name: '进入剪辑' }).click({ timeout: 30000 })
  await expect(page.locator('.pr-strip button')).toHaveCount(2)
  await expect(busy).toHaveAttribute('data-busy', 'false')
  return { click, busy, center, task }
}

test('离开项目暂停连播，手动导出跨页继续，任务中心可停止，关闭面板不影响下载', async ({ page }) => {
  test.setTimeout(90000)
  const { click, busy, center, task } = await openEditor(page)
  const clip = page.locator('.pr-player video')
  await click('从头连播')
  await expect(clip).toHaveJSProperty('paused', false)
  await click('返回工作室')
  await expect(clip).toHaveJSProperty('paused', true)
  await page.locator('.top-tab .row').click()
  await expect(clip).toHaveJSProperty('paused', true)

  const downloads: string[] = []
  page.on('download', (file) => downloads.push(file.suggestedFilename()))
  await click('导出本集')
  await expect(busy).toHaveAttribute('data-busy', 'true')
  await page.locator('.top-tab .close-tab').click()
  await expect(page.getByRole('heading', { name: '剪辑', exact: true })).toBeVisible()
  await click('剧本')
  await click('任务中心')
  await expect(task).toContainText('导出本集')
  await task.getByRole('button', { name: '停止', exact: true }).click()
  await expect(busy).toHaveAttribute('data-busy', 'false')
  if (await center.isVisible()) await page.keyboard.press('Escape')
  await click('剪辑')
  await click('导出本集')
  await click('制作资产库')
  await click('任务中心')
  await expect(task).toContainText('导出本集')
  await expect(task).toContainText(/[1-9]\d?%/)
  const download = page.waitForEvent('download', { timeout: 30000 })
  await center.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(center).not.toBeVisible()
  const result = await download
  expect(result.suggestedFilename()).toMatch(/第1集\.(webm|mp4)$/)
  expect((await stat(await result.path())).size).toBeGreaterThan(10000)
  expect(downloads).toEqual([result.suggestedFilename()])
  await expect(busy).toHaveAttribute('data-busy', 'false')
  await expect(page.getByRole('heading', { name: '制作资产库' })).toBeVisible()
})

test('后期处理中可收起切页，任务中心定位原镜，后台完成后只保存到目标镜头', async ({ page }) => {
  const { click, busy, center, task } = await openEditor(page)
  const panel = page.getByRole('dialog', { name: '后期处理' })
  const available = { ready: true, detail: '已就绪' }
  const postprocess = { ...available, deflicker: true, upscale: false, interpolate: false }
  await page.route('**/api/sound-status', (route) =>
    route.fulfill({ json: { value: { postprocess, speech: available, sync: available, music: available } } }),
  )
  const requests: Route[] = []
  await page.route('**/api/sound', (route) => {
    requests.push(route)
  })
  await click('后期处理')
  await panel.getByLabel('减闪').check()
  await click('处理本镜')
  await expect.poll(() => requests.length).toBe(1)
  expect(requests[0].request().postDataJSON().kind).toBe('postprocess')
  await expect(busy).toHaveAttribute('data-busy', 'true')
  await click('收起')
  await expect(panel).not.toBeVisible()
  await click('剧本')
  await click('任务中心')
  await task.getByRole('button', { name: '定位', exact: true }).click()
  await expect(center).not.toBeVisible()
  await expect(panel).toContainText('镜头 1')
  await expect(panel.getByRole('button', { name: '停止生成' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).not.toBeVisible()
  await click('剪辑')
  const strip = page.locator('.pr-strip button')
  await strip.nth(1).click()
  await expect(busy).toHaveAttribute('data-busy', 'true')
  const video = testVideo().video.replace('video/webm', 'video/mp4')
  await requests[0].fulfill({ json: { value: { video, width: 96, height: 64, fps: 4, seconds: 3 } } })
  await expect(busy).toHaveAttribute('data-busy', 'false')
  await expect(strip.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 540)
  expect(requests).toHaveLength(1)
  await page.reload()
  await click('剪辑')
  await expect(page.locator('.pr-origin')).toContainText('减闪')
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96)
})
