import { expect, test } from '@playwright/test'
import { h3Model, wan14Model, wanModel } from '../src/media.ts'

test('分级设置与单镜覆盖彼此独立，保存后重开保留', async ({ page }) => {
  test.setTimeout(150000)
  const ready = { ready: true, port: 8188, detail: '已就绪' }
  const status = {
    providers: { codex: { ready: false }, deepseek: { ready: false }, gemini: { ready: false } },
    keys: {},
    models: {},
    media: {
      comfyui: {
        ...ready,
        lightx2v: ready,
        images: { 'flux-2-klein-4b': ready },
        videos: {
          [wanModel.id]: ready,
          [wan14Model.id]: ready,
          [h3Model.id]: ready,
        },
      },
    },
  }
  const calls: string[] = []
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: status } })
    calls.push(path)
    return route.abort()
  })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  const toggle = field('单独设置精品镜头')
  const grade = field('本镜等级')
  const strip = page.locator('.pr-strip button')
  const panel = page.locator('.pr-tier')
  const settings = () => page.getByTitle('生成设置').click()
  const saved = () => expect(page.getByText('已保存', { exact: true })).toBeVisible()

  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await settings()
  await expect(toggle).not.toBeChecked()
  await field('视频生成模型').selectOption(wan14Model.id)
  await toggle.check()
  await expect(field('精品镜头采样模式')).toHaveValue('lightx2v')
  await field('精品镜头采样模式').selectOption('standard')
  await expect(field('视频采样模式')).toHaveValue('lightx2v')
  await field('精品镜头模型').selectOption(h3Model.id)
  await expect(field('精品镜头分辨率').locator('option')).toHaveText(['480p', '576p', '720p'])
  await field('精品镜头分辨率').selectOption('576p')
  await expect(field('视频生成分辨率')).toHaveValue('480p')
  await expect(field('精品镜头采样模式')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await toggle.scrollIntoViewIfNeeded()
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2)
  await page.setViewportSize({ width: 1440, height: 900 })
  await click('完成')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await settings()
  await expect(toggle).toBeChecked()
  await expect(field('精品镜头模型')).toHaveValue(h3Model.id)
  await expect(field('精品镜头分辨率')).toHaveValue('576p')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await field('剧本原文').fill(
    '第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ 林晚走向码头。\n△ 林晚挥手告别。',
  )
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await expect(strip).toHaveCount(2)
  await expect(grade).toHaveValue('inherit')
  await grade.selectOption('standard')
  await field('本镜采样模式').selectOption('standard')
  await expect(strip.first()).toContainText('标准 20 步')
  await strip.nth(1).click()
  await expect(grade).toHaveValue('inherit')
  await grade.selectOption('premium')
  await expect(strip.nth(1)).toContainText('精品')
  await expect(strip.nth(1)).not.toContainText('步')
  await expect(field('本镜采样模式')).toHaveCount(0)
  await expect(panel).toContainText('MiniMax H3')
  await expect(panel).toContainText('576p')
  await expect(panel).toContainText('导演建议')
  await saved()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await click('分镜')
  await click('编辑分镜')
  await strip.first().click()
  await expect(grade).toHaveValue('standard')
  await expect(field('本镜采样模式')).toHaveValue('standard')
  await expect(field('本镜采样模式').locator('option[value=inherit]')).toContainText('4 步')
  await strip.nth(1).click()
  await expect(grade).toHaveValue('premium')
  await expect(panel).toContainText('576p')
  await click('分级设置')
  await expect(field('精品镜头分辨率')).toHaveValue('576p')
  await toggle.uncheck()
  await click('完成')
  await expect(grade).toHaveValue('premium')
  await expect(panel).toContainText('共用常规设置')
  await expect(field('本镜采样模式')).toHaveValue('inherit')
  await grade.selectOption('inherit')
  await expect(strip.first()).toContainText('标准 20 步')
  expect(calls).toEqual([])
})
