import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { testVideo } from './videoFixture.ts'

test('KEEP 按需启用，跳过无脸画面，保存多人报告，改变强度后再同步口型', async ({ page }) => {
  test.setTimeout(120_000)
  const available = { ready: true, detail: '已就绪' }
  const postprocess = { ...available, restoreFaces: false, interpolate: true, upscale: true, deflicker: true }
  const video = testVideo().video.replace('video/webm', 'video/mp4')
  const empty = { tracks: 0, frames: 0, faces: 0, skipped: 3 }
  const detected = { tracks: 3, frames: 21, faces: 58, skipped: 7 }
  let faceReport = empty
  const requests: Record<string, unknown>[] = []
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const reply = (value: unknown) => route.fulfill({ json: { value } })
    if (path === '/api/status') return reply({ providers: {}, keys: {}, models: {} })
    if (path === '/api/sound-status')
      return reply({
        postprocess,
        speech: available,
        sync: available,
        latentsync: available,
        music: available,
      })
    if (path !== '/api/sound') return route.abort()
    const data = route.request().postDataJSON()
    if (data.kind === 'speech')
      return reply('data:audio/wav;base64,' + readFileSync('public/voices/kokoro-52.wav').toString('base64'))
    requests.push(data)
    if (data.kind === 'sync') return reply(video)
    if (data.kind === 'postprocess')
      return reply({ video, width: 96, height: 64, fps: 24, seconds: 3, faceReport })
    return route.abort()
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const modal = page.getByRole('dialog', { name: '后期处理' })
  const keep = modal.getByLabel('KEEP 人脸修复')
  const license = modal.getByText('KEEP 仅限非商业用途（S-Lab License 1.0），商用请另获授权。')
  const strength = modal.getByLabel('人脸修复强度')
  const apply = modal.getByRole('button', { name: '处理本镜' })
  const player = page.locator('.pr-player video')
  await page.goto('/')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('视频生成', { exact: true }).selectOption('demo')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await page.getByLabel('剧本原文').fill('第 1 集 海风\n场1-1 夜 外 码头\n出场人物：林晚\n林晚：等一下。')
  for (const label of [
    '进入画布',
    '分析剧本',
    '确认形式',
    '制作分镜',
    '生成第 1 集分镜',
    '编辑分镜',
    '生成本集预演',
    '确认预演',
  ])
    await click(label)
  await expect(player).toHaveJSProperty('videoWidth', 540, { timeout: 30000 })
  await click('后期处理')
  await expect(keep).not.toBeChecked()
  await expect(license).toBeVisible()
  await expect(keep).toBeDisabled()
  await expect(modal).toContainText('npm run local:keep')
  await expect(modal.getByLabel('2× 补帧')).toBeEnabled()
  postprocess.restoreFaces = true
  await click('刷新组件')
  await keep.check()
  await expect(strength).toHaveValue('0.6')
  await apply.click()
  await expect(modal).toContainText('未找到可修复的人脸')
  await expect(modal).not.toContainText('已应用')
  await expect(player).toHaveJSProperty('videoWidth', 540)
  const original = requests[0].video
  expect(requests[0]).toEqual({
    kind: 'postprocess',
    video: original,
    restoreFaces: true,
    faceStrength: 0.6,
    interpolate: false,
    upscale: false,
    deflicker: false,
  })
  faceReport = detected
  await strength.fill('0.75')
  await apply.click()
  await expect(modal).toContainText('3 条人脸轨迹')
  await expect(modal).toContainText('21 帧，共修复 58 处人脸。跳过 7 处')
  await expect(player).toHaveJSProperty('videoWidth', 96)
  await page.keyboard.press('Escape')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('剪辑')
  await expect(page.locator('.pr-origin')).toContainText('KEEP 人脸修复 75%')
  await click('后期处理')
  await expect(keep).toBeChecked()
  await expect(strength).toHaveValue('0.75')
  await expect(modal).toContainText('3 条人脸轨迹')
  faceReport = empty
  await apply.click()
  await expect(modal).toContainText('未替换当前视频')
  await expect(modal).toContainText('3 条人脸轨迹')
  await click('撤销画面增强')
  await expect(player).toHaveJSProperty('videoWidth', 540)
  await modal.getByLabel('2× 补帧').check()
  await apply.click()
  await expect(modal).toContainText('KEEP 未修复人脸 · 2× 补帧')
  await expect(modal).toContainText('仅应用了其他画面增强')
  await click('撤销画面增强')
  faceReport = detected
  await modal.getByRole('button', { name: '配音与配乐' }).click()
  await modal.getByLabel('配音文本').fill('等一下。')
  await click('生成配音')
  await expect(keep).toBeChecked()
  await expect(license).toBeVisible()
  await click('同步口型')
  await expect(modal).toContainText('已在增强片上同步')
  expect(requests.slice(-2)).toMatchObject([
    {
      kind: 'postprocess',
      restoreFaces: true,
      faceStrength: 0.75,
      interpolate: true,
      upscale: true,
      video: original,
    },
    { kind: 'sync', video },
  ])
  await strength.fill('0.5')
  await click('同步口型')
  await expect(modal).toContainText('KEEP 人脸修复 50%')
  expect(requests.slice(-2)).toMatchObject([
    { kind: 'postprocess', faceStrength: 0.5, video: original },
    { kind: 'sync', video },
  ])
  await page.setViewportSize({ width: 390, height: 760 })
  await expect(license).toBeVisible()
  await click('画面增强')
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy()
  postprocess.restoreFaces = false
  await click('刷新组件')
  await expect(modal).toContainText('npm run local:keep')
  await expect(apply).toBeDisabled()
  await expect(strength).toBeDisabled()
  await keep.uncheck()
  await expect(apply).toBeEnabled()
  await apply.click()
  await expect(modal).toContainText('画面增强已更新')
  expect(requests.at(-1)).not.toHaveProperty('restoreFaces')
  expect(requests.at(-1)).not.toHaveProperty('faceStrength')
})
