import { expect, test, type Page } from '@playwright/test'
import { testVideo } from './videoFixture.ts'

const face = {
  x: 0.5,
  y: 0.4,
  w: 0.52,
  h: 0.78,
  confidence: 0.99,
  yaw: 8,
  pitch: 5,
  roll: 1,
  light: 138,
  contrast: 50,
}
const pass = { verdict: 'pass', summary: '前景人脸清晰。', issues: [], suggestion: '' }
const reject = {
  verdict: 'reject',
  summary: '前景人物面部被遮挡。',
  issues: ['眼睛被帽檐遮住'],
  suggestion: 'Move closer to Lin on the misty pier, both eyes visible.',
}

async function setup(page: Page, mode: 'reframe' | 'metrics' | 'cloud') {
  test.setTimeout(90_000)
  const cloud = mode === 'cloud'
  const settings = {
    url: 'https://video.example/v1',
    protocol: 'ark',
    model: 'test-model',
    mode: 'image',
    resolution: '720p',
    audio: false,
  }
  const ready = { ready: true, port: 8188, detail: '可用' }
  const status = {
    providers: { codex: { ready: true, cli: true }, deepseek: { ready: false }, gemini: { ready: false } },
    catalog: { codex: [{ id: 'director-pro', label: 'Director Pro', efforts: ['low', 'high'] }] },
    keys: {},
    models: {},
    media: {
      frameInspector: !cloud,
      comfyui: { ...ready, model: 'wan2.2-ti2v-5b', images: { 'flux-2-klein-4b': ready } },
      customVideo: { ...ready, hasKey: true, model: settings.model, settings },
    },
  }
  const { frames, video } = testVideo()
  const calls: string[] = []
  const checks: { prompt: string; refs: { data: string }[] }[] = []
  const videoChecks: { refs: { name: string; data: string }[] }[] = []
  let images = 0
  let submittedFrame = ''
  let hasCloudTask = false
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const ok = (value: unknown) => route.fulfill({ json: { value } })
    if (path === '/api/status') return ok(status)
    const body = route.request().postDataJSON()
    if (path === '/api/video-task' && body.action === 'list') {
      const task = {
        shotId: body.shots[0].shotId,
        taskId: 'original-01',
        compatible: true,
        state: 'pending',
        seconds: 4,
      }
      return ok(hasCloudTask ? [task] : [])
    }
    if (path === '/api/text') {
      if (body.frameReview) {
        calls.push('review')
        checks.push(body)
        return ok(JSON.stringify(cloud || (mode === 'reframe' && checks.length === 1) ? reject : pass))
      }
      if (body.directorReview) {
        calls.push('videoReview')
        videoChecks.push(body)
        return ok(JSON.stringify(pass))
      }
      return ok(JSON.stringify({ frame: 'Lin stands on a misty pier.', motion: 'She waves twice.' }))
    }
    calls.push(path)
    if (path === '/api/face-match' && body.inspectFrame)
      return ok({ width: 96, height: 64, faces: [face], similar: [] })
    if (path === '/api/image') return ok(frames[images++])
    if (path === '/api/video') {
      submittedFrame = body.refs[0].data
      return ok(video)
    }
    return route.abort()
  })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const modal = page.getByRole('dialog', { name: '确认生成视频' })
  const report = page.locator('.pr-frame-review')
  const check = field('导演检查首帧')
  const vision = modal.getByRole('checkbox', { name: /导演看图复核/ })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await field('剧本原文').fill('第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ 林晚挥手告别。')
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('助手分工')
  await field('分镜导演').selectOption('codex')
  await field('视频生成').selectOption(cloud ? 'customVideo' : 'comfyui')
  await click('完成')
  if (cloud) {
    await click('设置首帧')
    await page.getByLabel('上传首帧').setInputFiles({
      name: 'frame.png',
      mimeType: 'image/png',
      buffer: Buffer.from(frames[0].split(',')[1], 'base64'),
    })
    await click('应用首帧')
  }
  await click(mode === 'metrics' ? '批量生成视频' : '生成视频')
  await expect(check).toBeChecked()
  await expect(modal).toContainText(cloud ? '发送首帧，' : '发送首帧与相关人脸局部')
  await expect(modal).toContainText('手动指定帧和云端首帧只检查')
  await expect(modal).toContainText('异常眯眼、道具接触与受力')
  await expect(modal).toContainText('半截人物')
  await expect(modal).toContainText('本镜多时刻人脸局部')
  await expect(modal).toContainText('五官漂移')
  return {
    click,
    check,
    vision,
    modal,
    report,
    checks,
    videoChecks,
    calls,
    frames,
    submitted: () => submittedFrame,
    attachCloudTask: () => {
      hasCloudTask = true
    },
  }
}

test('默认由导演检首帧，重构后复检再提交，重开可查记录，手动换帧清除旧结论', async ({ page }) => {
  const { click, modal, report, calls, checks, videoChecks, frames, submitted } = await setup(page, 'reframe')
  await expect(modal).toContainText('本机 Klein 最多重构 2 次')
  await click('确认生成')
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96, { timeout: 20000 })
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0)
  expect(calls).toEqual([
    '/api/image',
    '/api/face-match',
    'review',
    '/api/image',
    '/api/face-match',
    'review',
    '/api/video',
    ...Array(6).fill('/api/face-match'),
    'videoReview',
  ])
  expect(submitted()).toBe(frames[1])
  expect(checks[0].refs).toHaveLength(2)
  expect(videoChecks).toHaveLength(1)
  expect(videoChecks[0].refs.map((r) => r.name)).toEqual(['镜头抽帧', '本镜前排面部对照'])
  expect(videoChecks[0].refs[1].data).toMatch(/^data:image\/jpeg;base64,/)
  await expect(report.locator('summary')).toHaveText('首帧检查 · 通过 · 重构 1 次')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await report.locator('summary').click()
  await expect(report.getByText(/前景人脸清晰/)).toBeVisible()
  await click('更换首帧')
  await click('恢复自动选择')
  await expect(report).toHaveCount(0)
})

test('批量关闭看图授权后保留本机检测，导演仅收文字和指标', async ({ page }) => {
  const { click, check, vision, modal, checks, calls, report } = await setup(page, 'metrics')
  await vision.uncheck()
  await expect(check).toBeChecked()
  await expect(modal).toContainText('分镜文字和本机检测指标，不发送图片')
  await expect(modal).not.toContainText('异常眯眼')
  await expect(modal).not.toContainText('五官漂移')
  await click('确认生成')
  await expect(report.locator('summary')).toHaveText('首帧检查 · 通过', { timeout: 20000 })
  await expect.poll(() => calls).toContain('/api/video')
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0)
  expect(calls).toEqual(['/api/image', '/api/face-match', 'review', '/api/video'])
  expect(checks).toHaveLength(1)
  expect(checks[0].refs).toEqual([])
  expect(checks[0].prompt).toContain('"measured"')
  expect(JSON.stringify(checks[0])).not.toContain('data:image/')
})

test('自定义图生视频无本机检测时可授权导演看图，拒绝后不改手动帧、不提交云端', async ({ page }) => {
  const { click, check, vision, modal, checks, calls, report, attachCloudTask } = await setup(page, 'cloud')
  await expect(modal).toContainText('npm run local:keep')
  await vision.uncheck()
  await expect(check).toBeDisabled()
  await expect(check).not.toBeChecked()
  await vision.check()
  await expect(check).toBeChecked()
  await click('确认生成')
  await expect(report.locator('summary')).toHaveText('首帧检查 · 未通过')
  await report.locator('summary').click()
  await expect(report.getByText(reject.issues[0])).toBeVisible()
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0)
  expect(calls).toEqual(['review'])
  expect(checks[0].refs).toHaveLength(1)
  attachCloudTask()
  await click('生成视频')
  await expect(modal.getByRole('button', { name: '继续查询' })).toBeEnabled()
  await expect(check).toHaveCount(0)
})
