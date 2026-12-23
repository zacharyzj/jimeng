import { expect, test, type Page } from '@playwright/test'
import type { CloudJob, CustomVideoSettings } from '../src/customVideo.ts'
import { testVideo } from './videoFixture.ts'

const settings: CustomVideoSettings = {
  url: 'https://video.example/v1',
  protocol: 'evolink',
  model: 'studio/video-test',
  mode: 'text',
  resolution: '720p',
  audio: false,
}
const token = 'bb3cfc03-3b48-437f-876c-41e52a9b88bd'
const action = '林晚挥手告别。'
type Slot = { shotId: string; receipt?: string }
type Task = Slot & { action: string; projectId: string; shots?: Slot[]; seconds: number; token?: string }

async function project(page: Page, loseSubmission = false) {
  const status = {
    providers: { codex: { ready: false }, deepseek: { ready: false }, gemini: { ready: false } },
    keys: {},
    models: {},
    media: {
      customVideo: { ready: true, hasKey: true, model: settings.model, settings, detail: '已配置' },
    },
  }
  const calls: Task[] = []
  const unexpected: string[] = []
  const requests = (action: string) => calls.filter((call) => call.action === action)
  // Keep the simulated server-side job alive across a full page reload.
  let job: CloudJob | undefined
  let owner = ''
  let finished = false
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const ok = (value: unknown) => route.fulfill({ json: { value } })
    if (path === '/api/status' || path === '/api/config') return ok(status)
    if (path !== '/api/video-task') {
      unexpected.push(path)
      return route.abort()
    }
    const input: Task = route.request().postDataJSON()
    calls.push(input)
    if (input.action === 'list') {
      const found =
        input.projectId === owner && input.shots?.some((s) => s.shotId === job?.shotId && !s.receipt)
      return ok(found && job ? [job] : [])
    }
    if (input.action === 'submit' && !job) {
      owner = input.projectId
      job = {
        shotId: input.shotId,
        token,
        model: settings.model,
        resolution: settings.resolution,
        seconds: Math.max(input.seconds, 4),
        compatible: true,
        state: loseSubmission ? 'unknown' : 'pending',
        taskId: loseSubmission ? undefined : 'video-job-01',
      }
      if (loseSubmission)
        return route.fulfill({ status: 400, json: { error: '提交结果未知，已阻止自动重发。' } })
      return ok(job)
    }
    if (
      input.action === 'poll' &&
      job?.taskId &&
      input.projectId === owner &&
      input.shotId === job.shotId &&
      input.token === job.token
    ) {
      if (!finished) return ok({ state: 'pending', nextPoll: Date.now() + 60_000 })
      job.state = 'delivered'
      return ok({ state: 'completed', data: testVideo().video })
    }
    unexpected.push(input.action)
    return route.fulfill({ status: 400, json: { error: '未预期的视频任务操作' } })
  })

  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const dialog = page.getByRole('dialog', { name: '确认生成视频' })
  const stop = page.getByRole('button', { name: /^停止(?:等待)?$/ })
  await page.goto('/')
  await button('本地工作区').waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ ' + action)
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await expect(page.locator('.pr-strip button')).toHaveCount(1)
  await click('助手分工')
  await page.getByLabel('视频生成', { exact: true }).selectOption('customVideo')
  await click('完成')
  await click('生成视频')
  await expect(dialog).toContainText(settings.model)
  await expect(dialog).toContainText('文生视频')
  await expect.poll(() => requests('list').length).toBeGreaterThan(0)
  expect(requests('submit')).toHaveLength(0)
  await dialog.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect.poll(() => requests('submit').length).toBe(1)
  const submission = requests('submit')[0]
  expect(submission).toMatchObject({
    projectId: expect.any(String),
    shotId: expect.any(String),
    settings,
    prompt: expect.stringContaining(action),
  })
  expect(submission).not.toHaveProperty('frame')
  expect(JSON.stringify(submission)).not.toContain('data:image/')
  return {
    requests,
    submission,
    unexpected,
    dialog,
    stop,
    click,
    finish: () => {
      finished = true
    },
  }
}

test('自定义文生视频停止等待后重新打开项目，继续查询原任务并保存视频，只提交一次', async ({ page }) => {
  const { requests, submission, unexpected, dialog, stop, click, finish } = await project(page)
  await expect.poll(() => requests('poll').length).toBe(1)
  await stop.click()
  await expect(stop).toHaveCount(0)
  await expect(page.locator('.feed')).toContainText('已停止本机等待')
  await expect(page.locator('.pr-player video')).toHaveCount(0)
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  const before = requests('list').length
  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await click('批量生成视频')
  const resume = dialog.getByRole('button', { name: '继续查询', exact: true })
  await expect(resume).toBeEnabled()
  expect(requests('list').length).toBeGreaterThan(before)
  expect(requests('poll')).toHaveLength(1)
  finish()
  await resume.click()
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96, { timeout: 20_000 })
  await expect(stop).toHaveCount(0, { timeout: 20_000 })
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96)
  const poll = { action: 'poll', projectId: submission.projectId, shotId: submission.shotId, token }
  expect(requests('poll')).toEqual([poll, poll])
  expect(requests('submit')).toHaveLength(1)
  expect(unexpected).toEqual([])
})

test('提交结果未知时保留记录，重新打开批量面板可补录任务 ID，不自动重发', async ({ page }) => {
  const { requests, unexpected, dialog, stop, click } = await project(page, true)
  await expect(stop).toHaveCount(0)
  await expect(page.locator('.feed')).toContainText('提交结果未知')
  await click('批量生成视频')
  await expect(dialog).toContainText('提交结果未知')
  await expect(dialog.getByRole('button', { name: '补录任务 ID' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: /^(确认生成|继续查询)$/, disabled: false })).toHaveCount(0)
  expect(requests('poll')).toHaveLength(0)
  expect(requests('submit')).toHaveLength(1)
  expect(unexpected).toEqual([])
})
