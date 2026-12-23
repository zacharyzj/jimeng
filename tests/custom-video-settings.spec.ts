import { expect, test, type Page } from '@playwright/test'
import type { CustomVideoSettings, CustomVideoStatus } from '../src/customVideo.ts'

type Changes = { customVideo?: CustomVideoSettings | null; customVideoKey?: string }

async function studio(page: Page) {
  const calls: Changes[] = []
  const state: { customVideo?: CustomVideoStatus } = {}
  const extra: string[] = []
  await page.route('https://video.example.test/**', (route) => {
    extra.push(route.request().url())
    return route.abort()
  })
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/config') {
      const changes: Changes = request.postDataJSON()
      calls.push(changes)
      const settings = changes.customVideo
      if (settings === null) delete state.customVideo
      else if (settings) {
        const hasKey =
          changes.customVideoKey === undefined ? !!state.customVideo?.hasKey : !!changes.customVideoKey
        const ready = !!settings.noKey || hasKey
        state.customVideo = {
          ready,
          settings,
          hasKey,
          model: settings.model,
          detail: ready ? '已配置' : '请填写视频密钥',
        }
      }
    } else if (path !== '/api/status') {
      extra.push(path)
      return route.abort()
    }
    return route.fulfill({
      json: {
        value: {
          providers: { codex: { ready: false }, gemini: { ready: false }, deepseek: { ready: false } },
          keys: {},
          models: {},
          media: state,
        },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const panel = page.getByRole('dialog', { name: '模型接入设置' }).locator('.video-api')
  return { calls, extra, click, field, panel }
}

test('自定义视频 API 手动填写 EvoLink 首帧路径，模型跟随服务，只保留公开配置', async ({ page }) => {
  const { calls, extra, click, field, panel } = await studio(page)
  const settings = {
    protocol: 'evolink',
    url: 'https://video.example.test/v1',
    model: 'studio/short-video',
    mode: 'image',
    resolution: '1080p',
    audio: true,
    uploadPath: '/images/references',
  }
  const key = 'fake-local-video-key'
  await page.getByTitle('生成设置').click()
  await expect(field('图片生成').locator('option[value="customVideo"]')).toHaveCount(0)
  await field('图片生成').selectOption('custom')
  await field('视频生成').selectOption('customVideo')
  await click('配置视频 API')
  await expect(field('视频 API 地址')).toBeVisible()
  await expect(field('视频 API 地址')).toHaveValue('')
  await expect(field('视频模型 ID')).toHaveValue('')
  await field('视频接口格式').selectOption(settings.protocol)
  await field('视频 API 地址').fill(settings.url)
  await field('视频模型 ID').fill(settings.model)
  await field('视频生成模式').selectOption(settings.mode)
  await field('视频接口分辨率').selectOption(settings.resolution)
  await field('生成声音').check()
  await expect(field('首帧上传路径')).toHaveValue('')
  await field('首帧上传路径').fill('https://video.example.test/images')
  await click('保存并返回')
  await expect(panel.getByRole('alert')).toContainText('首帧上传路径')
  expect(calls).toHaveLength(0)
  await field('首帧上传路径').fill(settings.uploadPath)
  await field('视频 API Key').fill(key)
  await click('保存设置')
  await expect(panel).not.toBeVisible()
  expect(calls).toEqual([{ customVideo: settings, customVideoKey: key }])
  await expect(field('图片生成')).toHaveValue('custom')
  await expect(field('视频生成模型')).toHaveValue(settings.model)
  await expect(field('视频生成模型')).toBeDisabled()
  await expect(field('视频生成分辨率')).toHaveValue(settings.resolution)
  await expect(field('视频生成分辨率')).toBeDisabled()
  await click('完成')
  const stored = await page.evaluate(() => ({ ...localStorage }))
  expect(JSON.stringify(stored)).not.toContain(key)
  expect(JSON.parse(stored['muxu.agent-defaults.v2']).mediaAgents.video).toEqual({
    provider: 'customVideo',
  })
  await page.reload()
  await page.getByTitle('生成设置').click()
  await expect(field('视频生成')).toHaveValue('customVideo')
  await expect(field('视频生成模型')).toHaveValue(settings.model)
  expect(calls.at(-1)).toEqual({ customVideo: settings })
  await click('配置视频 API')
  await expect(field('视频 API Key')).toHaveValue('')
  await expect(field('首帧上传路径')).toHaveValue(settings.uploadPath)
  await field('生成声音').uncheck()
  await click('保存并返回')
  await expect(panel).not.toBeVisible()
  expect(calls.at(-1)).toEqual({ customVideo: { ...settings, audio: false } })
  await click('配置视频 API')
  await click('清除视频密钥')
  await click('保存并返回')
  await expect(page.getByText('请填写视频密钥', { exact: false })).toBeVisible()
  expect(calls.at(-1)?.customVideoKey).toBe('')
  await click('配置视频 API')
  await click('清空视频接入')
  await click('保存设置')
  await expect(panel).not.toBeVisible()
  expect(calls.at(-1)).toEqual({ customVideo: null })
  expect(await page.evaluate(() => localStorage.getItem('muxu.service-models.v2'))).not.toContain(
    settings.url,
  )
  expect(extra).toEqual([])
})

test('切换协议或地址清空视频密钥，方舟图生视频直接发送首帧，文生视频不上传', async ({ page }) => {
  const { calls, extra, click, field, panel } = await studio(page)
  await click('模型接入')
  await page.locator('summary').filter({ hasText: '自定义模型 ID' }).click()
  await click('添加自定义视频 API')
  await page.setViewportSize({ width: 760, height: 600 })
  await field('视频接口格式').selectOption('evolink')
  await field('视频 API 地址').fill('https://video.example.test/v1')
  await field('视频模型 ID').fill('demo-video')
  await field('视频生成模式').selectOption('image')
  await field('首帧上传路径').fill('/media')
  await field('视频 API Key').fill('fake-local-key')
  await field('视频接口格式').selectOption('ark')
  await expect(field('视频 API Key')).toHaveValue('')
  await expect(field('首帧上传路径')).toHaveCount(0)
  await expect(panel).toContainText('直接发送至方舟')
  await field('视频 API Key').fill('fake-replacement')
  await field('视频 API 地址').fill('https://video.example.test/api/v3')
  await expect(field('视频 API Key')).toHaveValue('')
  await field('视频生成模式').selectOption('text')
  await expect(panel).toContainText('不发送首帧')
  await field('视频生成模式').selectOption('image')
  await field('视频无需密钥').check()
  await expect(field('视频 API Key')).toBeDisabled()
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await click('保存并返回')
  await expect(panel).not.toBeVisible()
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({
    customVideo: { protocol: 'ark', url: 'https://video.example.test/api/v3', mode: 'image', noKey: true },
    customVideoKey: '',
  })
  expect(calls[0].customVideo).not.toHaveProperty('uploadPath')
  expect(extra).toEqual([])
})
