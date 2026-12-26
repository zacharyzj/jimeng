import { loadImage } from '@napi-rs/canvas'
import { expect, test, type Page } from '@playwright/test'
import { testVideo } from './videoFixture.ts'

const director = { provider: 'codex', model: 'director-pro', effort: 'high' }
const direction = {
  frame: '林晚 raises her right hand on a misty pier, medium shot.',
  motion: 'Her hand waves twice as the camera tracks slowly forward.',
}
const review = {
  summary: '人物动作与分镜一致，但有一处连续性问题。',
  issues: ['挥手时袖口颜色突变。'],
  suggestion: '重拍时保持雨衣袖口为亮黄色。',
}
const failure = '模拟导演看图服务暂不可用'

type Call = { path: string; method: string; prompt: string; refs: { type: string; data: string }[] }

async function generate(page: Page, mode: 'local' | 'review' | 'failure' | 'preview') {
  const status = {
    providers: { codex: { ready: true, cli: true }, deepseek: { ready: false }, gemini: { ready: false } },
    catalog: { codex: [{ id: director.model, label: 'Director Pro', efforts: ['low', 'high'] }] },
    keys: {},
    models: {},
    media: {
      comfyui: {
        ready: true,
        port: 8188,
        model: 'wan2.2-ti2v-5b',
        detail: 'Wan 可用',
        images: { 'flux-2-klein-4b': { ready: true, port: 8188, detail: 'Klein 可用' } },
      },
    },
  }
  const { frame, video } = testVideo()
  const calls: Call[] = []
  await page.route('**/api/**', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: status } })
    if (!['/api/text', '/api/image', '/api/video'].includes(path)) return route.abort()
    calls.push({ path, method: request.method(), ...request.postDataJSON() })
    if (path === '/api/image') return route.fulfill({ json: { value: frame } })
    if (path === '/api/video') return route.fulfill({ json: { value: video } })
    if (calls.length === 1) return route.fulfill({ json: { value: JSON.stringify(direction) } })
    if (mode === 'failure') return route.fulfill({ status: 503, json: { error: failure } })
    return route.fulfill({ json: { value: JSON.stringify(review) } })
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
  await page.getByRole('button', { name: /^补齐形象与场景图/ }).click()
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(2)
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('助手分工')
  await field('分镜导演').selectOption(director.provider)
  await field('分镜导演模型').selectOption(director.model)
  await field('分镜导演思考强度').selectOption(director.effort)
  await field('视频生成').selectOption('comfyui')
  await click('完成')
  await page.locator('.pr-strip button').first().click()
  await click('生成视频')
  const confirm = page.getByRole('dialog', { name: '确认生成视频' })
  const check = confirm.getByRole('checkbox', { name: /导演看图复核/ })
  await expect(check).toBeChecked()
  const vision = mode === 'review' || mode === 'failure'
  if (!vision) await check.uncheck()
  else await confirm.getByLabel('导演检查首帧').uncheck()
  if (mode === 'preview') {
    await confirm.getByRole('textbox', { name: /本镜动作与运镜要求/ }).fill('手臂挥动两次，机位不变')
    await confirm.getByRole('checkbox', { name: /先看首帧/ }).check()
  }
  expect(calls).toHaveLength(0)
  await confirm.getByRole('button', { name: '确认生成' }).click()
  if (mode === 'preview') {
    const preview = page.getByRole('dialog', { name: '确认镜头首帧' })
    await expect(preview).toBeVisible()
    await click('稍后确认')
    await click('多窗口制作')
    await click('打开分集')
    await expect(button('拆分镜')).toBeDisabled()
    await click('返回画布')
    await click('查看待确认首帧')
    await expect(preview).toBeVisible()
    expect(calls.map((c) => c.path)).toEqual(['/api/text', '/api/image'])
    await click('重画首帧')
    await expect.poll(() => calls.length).toBe(3)
    await expect(preview).toBeVisible()
    expect(calls.map((c) => c.path)).toEqual(['/api/text', '/api/image', '/api/image'])
    await click('用这张生成视频')
  }

  const player = page.locator('.pr-player video')
  await expect(player).toHaveJSProperty('videoWidth', 96, { timeout: 20_000 })
  await expect(button('停止')).toHaveCount(0, { timeout: 20_000 })
  const paths = ['/api/text', '/api/image', '/api/video']
  if (vision) paths.push('/api/text')
  if (mode === 'preview') paths.splice(1, 0, '/api/image')
  expect(calls.map((call) => call.path)).toEqual(paths)
  const [plan, image, clip, audit] = mode === 'preview' ? [calls[0], calls[2], calls[3]] : calls
  expect(plan).toMatchObject({ ...director, method: 'POST', refs: [] })
  expect(plan.prompt).toContain('林晚挥手告别')
  if (mode === 'preview') expect(plan.prompt).toContain('手臂挥动两次，机位不变')
  expect(plan.prompt).not.toContain('敲响舱门')
  expect(JSON.stringify(plan)).not.toMatch(/data:(image|video)\//)
  expect(image).toMatchObject({ provider: 'comfyui', model: 'flux-2-klein-4b' })
  expect(image.prompt).toContain(direction.frame)
  expect(clip).toMatchObject({
    provider: 'comfyui',
    model: 'wan2.2-ti2v-5b',
    refs: [{ type: 'image', data: frame }],
  })
  expect(clip.prompt).toContain(direction.motion)
  if (vision) {
    expect(audit).toMatchObject({ ...director, method: 'POST', refs: [{ type: 'image' }] })
    expect(audit.refs[0].data).toMatch(/^data:image\/jpeg;base64,/)
    expect(JSON.stringify(audit)).not.toContain('data:video/')
    const jpg = Buffer.from(audit.refs[0].data.split(',')[1], 'base64')
    expect(jpg.length).toBeLessThanOrEqual(3 * 1024 * 1024)
    const sheet = await loadImage(jpg)
    expect(sheet.width).toBeGreaterThan(96)
    expect(sheet.height).toBeGreaterThan(64)
  }
  await click('视频质检')
  const report = page.getByRole('dialog')
  await expect(report).toContainText('短边不足')
  return { report, player, click, calls }
}

test('单镜先由项目导演写首帧和运动指令，关闭复核后只做本地质检，不向导演发送媒体', async ({ page }) => {
  const { report, calls } = await generate(page, 'local')
  await expect(report).not.toContainText(review.summary)
  expect(calls.filter((call) => call.path === '/api/text')).toHaveLength(1)
})

test('单镜可先审首帧，重画时不重复调用导演，确认之后只生成一条视频', async ({ page }) => {
  const { calls } = await generate(page, 'preview')
  expect(calls.filter((c) => c.path === '/api/video')).toHaveLength(1)
})

test('勾选导演看图复核后只提交一张 JPEG 联图，质检报告同时显示本地警告与导演建议', async ({ page }) => {
  const { report } = await generate(page, 'review')
  await expect(report).toContainText(review.summary)
  await expect(report).toContainText(review.issues[0])
  await expect(report).toContainText(review.suggestion)
})

test('导演看图服务失败仍保存正式片与本地质检，重开项目后可以播放', async ({ page }) => {
  const { report, player, click, calls } = await generate(page, 'failure')
  await expect(report).toContainText(failure)
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await page.locator('.pr-strip button').first().click()
  await expect(player).toHaveJSProperty('videoWidth', 96)
  await player.evaluate(async (video: HTMLVideoElement) => {
    video.muted = true
    await video.play()
  })
  await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0)
  await click('视频质检')
  await expect(report).toContainText('短边不足')
  expect(calls).toHaveLength(4)
})
