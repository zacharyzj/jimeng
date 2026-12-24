import { test, expect } from '@playwright/test'
import { h3Model, wan14Model } from '../src/media.ts'
import { testVideo } from './videoFixture.ts'

test('分档批量按镜头提交，缺少精品模型时阻止投递，单镜返工不改另一镜', async ({ page }) => {
  test.setTimeout(90000)
  const { frame, video } = testVideo()
  const requests: Record<string, unknown>[] = []
  const status = {
    providers: { codex: { ready: false }, deepseek: { ready: false }, gemini: { ready: false } },
    keys: {},
    models: {},
    media: {
      comfyui: {
        ready: true,
        detail: '已启动',
        port: 8188,
        localRuns: true,
        canStartH3: true,
        videos: {
          [wan14Model.id]: { ready: true, port: 8000, detail: '可用' },
          [h3Model.id]: { ready: false, port: 8191, detail: '需要启动' },
        },
        lightx2v: { ready: true, detail: '加速已就绪' },
        images: { 'flux-2-klein-4b': { ready: true, detail: '可用' } },
      },
    },
  }
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const reply = (value: unknown) => route.fulfill({ json: { value } })
    if (path === '/api/status') return reply(status)
    if (path === '/api/start-comfy') {
      expect(route.request().postDataJSON()).toEqual({ h3: true })
      status.media.comfyui.videos[h3Model.id].ready = true
      status.media.comfyui.canStartH3 = false
      return reply(status.media.comfyui)
    }
    if (path === '/api/image') return reply(frame)
    if (path === '/api/video') {
      requests.push(route.request().postDataJSON())
      return reply(video)
    }
    if (path === '/api/local-video-status') {
      const { id } = route.request().postDataJSON()
      return reply({
        id,
        state: 'done',
        detail: '可取回',
        recipe: { fingerprint: id, workflowHash: 'fixture', inputs: {} },
      })
    }
    return route.abort()
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  await page.goto('/')
  await button('本地工作区').waitFor()
  await page.getByTitle('生成设置').click()
  await field('视频生成模型').selectOption(wan14Model.id)
  await field('视频采样模式').selectOption('standard')
  await field('单独设置精品镜头').check()
  await field('精品镜头模型').selectOption(h3Model.id)
  await field('精品镜头分辨率').selectOption('576p')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await field('剧本原文').fill(
    '第 1 集 晚归\n场1-1 夜 外 门前\n出场人物：阿青（蓝衣）\n△ 阿青走过门前。\n△ 阿青抬头看月亮。',
  )
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  const strip = page.locator('.pr-strip button')
  const tier = field('本镜等级')
  await strip.first().click()
  await tier.selectOption('standard')
  await strip.nth(1).click()
  await tier.selectOption('premium')
  await click('生成本集视频')
  const modal = page.getByRole('dialog', { name: '确认生成视频' })
  await expect(modal).toContainText('按镜头分级生成')
  await expect(modal).toContainText('576p')
  await expect(modal.getByRole('button', { name: '确认生成', exact: true })).toHaveCount(0)
  expect(requests).toHaveLength(0)
  await modal.getByRole('button', { name: '启动 H3 服务' }).click()
  async function confirm(count: number) {
    await modal.getByRole('button', { name: '确认生成', exact: true }).click()
    await expect.poll(() => requests.length, { timeout: 30000 }).toBe(count)
    await expect(button('停止')).toHaveCount(0, { timeout: 20000 })
    await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  }
  await confirm(2)
  expect(requests[0]).toMatchObject({
    provider: 'comfyui',
    model: wan14Model.id,
    resolution: '480p',
    lightx2v: false,
  })
  expect(requests[1]).toMatchObject({ provider: 'comfyui', model: h3Model.id, resolution: '576p' })
  expect(requests[1]).not.toHaveProperty('lightx2v')
  await strip.first().click()
  await tier.selectOption('premium')
  await click('重新生成')
  await confirm(3)
  expect(requests[2]).toMatchObject({ model: h3Model.id, resolution: '576p' })
  await strip.nth(1).click()
  await expect(tier).toHaveValue('premium')
})
