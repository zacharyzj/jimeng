import { expect, test } from '@playwright/test'
import { testVideo } from './videoFixture.ts'

test('A14B 默认四步生成两镜，单镜保存标准二十步重拍，另一镜仍沿用四步', async ({ page }) => {
  test.setTimeout(90_000)
  const model = 'wan2.2-i2v-a14b-q4-k-m'
  const klein = 'flux-2-klein-4b'
  const status = {
    providers: { codex: { ready: false }, deepseek: { ready: false }, gemini: { ready: false } },
    keys: {},
    models: {},
    media: {
      comfyui: {
        ready: true,
        port: 8188,
        model: 'wan2.2-ti2v-5b',
        detail: 'Wan 可用',
        videos: { [model]: { ready: true, port: 8000, detail: 'A14B 可用' } },
        lightx2v: { ready: true, port: 8000, detail: 'LightX2V 已就绪', firstLast: true },
        images: { [klein]: { ready: true, port: 8188, detail: 'Klein 可用' } },
      },
    },
  }
  const { video, frames } = testVideo()
  const calls: { path: string; model: string; lightx2v?: boolean; prompt: string }[] = []
  const clips = () => calls.filter((call) => call.path === '/api/video')
  let frame = 0
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: status } })
    calls.push({ path, ...route.request().postDataJSON() })
    if (path === '/api/image') return route.fulfill({ json: { value: frames[frame++] } })
    if (path === '/api/video') return route.fulfill({ json: { value: video } })
    return route.abort()
  })

  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const projectMode = field('视频采样模式')
  const mode = field('本镜采样模式')
  const shots = page.locator('.pr-strip button')
  const player = page.locator('.pr-player video')
  const dialog = page.getByRole('dialog', { name: '确认生成视频' })
  const saved = page.getByText('已保存', { exact: true })
  async function confirm(total: number) {
    await dialog.getByRole('button', { name: '确认生成', exact: true }).click()
    await expect.poll(() => clips().length, { timeout: 30_000 }).toBe(total)
    await expect(button('停止')).toHaveCount(0, { timeout: 20_000 })
    await expect(player).toHaveJSProperty('videoWidth', 96)
    await expect(saved).toBeVisible()
  }
  const actions = ['林晚走向码头。', '林晚挥手告别。']
  await page.goto('/')
  await button('本地工作区').waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await field('剧本原文').fill(
    '第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ ' + actions.join('\n△ '),
  )
  await page.getByTitle('生成设置').click()
  await field('视频生成模型').selectOption(model)
  await expect(projectMode).toHaveValue('lightx2v')
  await click('完成')
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await expect(shots).toHaveCount(2)
  await expect(mode).toHaveValue('inherit')
  await expect(mode.locator('option[value="lightx2v"]')).toContainText('4 步')
  await expect(mode.locator('option[value="standard"]')).toContainText('20 步')
  await mode.selectOption('standard')
  await click('生成本集视频')
  await expect(dialog).toContainText('按镜头采样')
  await expect(dialog).toContainText('LightX2V 加速 4 步 · 1 镜')
  await expect(dialog).toContainText('标准 20 步 · 1 镜')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await mode.selectOption('inherit')
  await click('生成本集视频')
  await expect(dialog).toContainText('LightX2V 加速 4 步 · 2 镜')
  await confirm(2)
  const expected = (pos: number, lightx2v: boolean) => ({
    path: '/api/video',
    provider: 'comfyui',
    model,
    lightx2v,
    prompt: expect.stringContaining(actions[pos]),
    refs: [{ data: frames[pos] }],
  })
  const image = { path: '/api/image', model: klein }
  expect(calls).toMatchObject([image, expected(0, true), image, expected(1, true)])

  await shots.nth(1).click()
  await expect(mode).toHaveValue('inherit')
  await expect(player).toHaveJSProperty('videoWidth', 96)
  const original = await player.evaluate((element: HTMLVideoElement) => element.currentSrc)
  await mode.selectOption('standard')
  await expect(mode).toHaveValue('standard')
  await expect(saved).toBeVisible()
  await expect(player).toHaveJSProperty('currentSrc', original)
  await expect(player).toHaveJSProperty('videoWidth', 96)
  await expect(page.locator('.pr-origin')).toContainText('LightX2V 加速 · 4 步')
  await expect(shots.first()).toContainText('加速 4 步')
  await expect(shots.nth(1)).toContainText('标准 20 步')
  await page.locator('.pr-script').screenshot({ path: test.info().outputPath('shot-mode.png') })
  await shots.first().click()
  await expect(mode).toHaveValue('inherit')
  await click('助手分工')
  await expect(projectMode).toHaveValue('lightx2v')
  await click('完成')
  await expect(saved).toBeVisible()
  expect(calls).toHaveLength(4)
  await click('指定尾帧')
  await click('使用下一镜首帧')
  await click('应用尾帧')
  await expect(button('已指定尾帧 · 更换')).toBeVisible()
  await expect(saved).toBeVisible()

  await page.reload()
  await click('助手分工')
  await expect(field('视频生成模型')).toHaveValue(model)
  await expect(projectMode).toHaveValue('lightx2v')
  await click('完成')
  await click('分镜')
  await click('编辑分镜')
  await shots.first().click()
  await expect(mode).toHaveValue('inherit')
  await shots.nth(1).click()
  await expect(mode).toHaveValue('standard')
  await expect(player).toHaveJSProperty('videoWidth', 96)
  await click('重新生成')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.vb-info strong')).toContainText('标准 · 20 步')
  expect(calls).toHaveLength(4)
  await confirm(3)
  await expect(page.locator('.pr-origin')).toContainText('标准 · 20 步')
  expect(calls.slice(4)).toMatchObject([expected(1, false)])

  await shots.first().click()
  await expect(mode).toHaveValue('inherit')
  await click('重新生成')
  await confirm(4)
  expect(calls.slice(5)).toMatchObject([
    { ...expected(0, true), wanEnd: true, refs: [{ data: frames[0] }, { data: frames[1] }] },
  ])
  await click('已指定尾帧 · 更换')
  await click('移除尾帧')
  await expect(button('指定尾帧')).toBeVisible()
  await shots.nth(1).click()
  await expect(mode).toHaveValue('standard')

  // A machine without the LoRAs must still be able to retake a standard shot.
  status.media.comfyui.lightx2v.ready = false
  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await shots.nth(1).click()
  await click('重新生成')
  await expect(dialog.getByRole('button', { name: '确认生成', exact: true })).toBeEnabled()
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await shots.first().click()
  await click('重新生成')
  await expect(dialog).toContainText('加速权重未就绪')
  await expect(dialog.getByRole('button', { name: '确认生成', exact: true })).toHaveCount(0)
  expect(clips()).toHaveLength(4)
})
