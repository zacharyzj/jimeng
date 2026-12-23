import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

async function studio(page: Page, replies: string[]) {
  const state = {
    keys: {},
    models: {},
    providers: {
      codex: { ready: false },
      antigravity: { ready: true, cli: true, detail: 'Antigravity CLI 已登录' },
      harness: { ready: false, cli: true, unverified: true, detail: '检测到 Harness 本机配置' },
      gemini: { ready: false },
      deepseek: { ready: true, api: true },
    },
  }
  const calls: { provider: string; prompt: string; refs: unknown[] }[] = []
  const requests: string[] = []
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    requests.push(path)
    if (path === '/api/status') return route.fulfill({ json: { value: state } })
    if (path !== '/api/text') return route.abort()
    calls.push(req.postDataJSON())
    return route.fulfill({ json: { value: replies.shift() } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  return {
    click: (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 }),
    calls,
    requests,
    state,
  }
}

test('自动检测本机 CLI，区分待验证状态，示例优先复用已登录编剧', async ({ page }) => {
  const { click, state, calls, requests } = await studio(page, ['《深海》灯塔管理员在清晨收到一张旧船票。'])
  await click('本地工作区')
  const dialog = page.getByRole('dialog', { name: '模型接入设置' })
  await expect(dialog.getByText('Antigravity CLI 已登录')).toBeVisible()
  const harness = dialog.locator('.access-provider').filter({ hasText: 'DeepSeek Harness' })
  await expect(harness).toContainText('登录待验证')
  await expect(harness.getByRole('button')).toHaveCount(0)
  await expect(dialog.locator('.access-sources input[type=password]')).toHaveCount(2)
  await expect(dialog.locator('.image-api input[type=password]')).toHaveCount(1)
  await expect(dialog.locator('.image-api input[type=password]')).toBeHidden()
  await expect(dialog.getByLabel('DeepSeek API Key')).toBeVisible()
  state.providers.harness = { ready: true, cli: true, unverified: false, detail: 'Harness CLI 已登录' }
  await click('刷新状态')
  await expect(harness).toContainText('Harness CLI 已登录')
  await click('取消')
  await click('试试示例')
  await expect(page.getByLabel('本次编剧')).toHaveValue('antigravity')
  expect(requests).toEqual(['/api/status', '/api/status'])
  await click('生成提示词')
  await expect(page.getByLabel('创作构想')).toHaveValue(/灯塔管理员/)
  expect(calls[0].provider).toBe('antigravity')
  expect(calls[0].refs).toEqual([])
  expect(requests).toEqual(['/api/status', '/api/status', '/api/text'])
})

test('CLI 按项目分工生成，仅发送文字参考，待验证编剧需确认', async ({ page }) => {
  const { click, calls, requests } = await studio(page, [
    JSON.stringify({ title: '月台', episodes: [{ title: '重逢', outline: '冬夜，林冬在车站等父亲。' }] }),
    JSON.stringify({ body: '场1 夜 外 车站\n林冬：列车来了。' }),
    JSON.stringify({ assets: [{ name: '车站', kind: 'scene', description: '夜色', episodes: [1] }] }),
    JSON.stringify({
      shots: [
        { scene: '车站', characters: [], camera: '全景', description: '火车进站', dialogue: '', seconds: 4 },
      ],
    }),
  ])
  const files = page.locator('.composer input[type=file]')
  await files.setInputFiles('public/styles/0.jpg')
  await expect(page.getByTitle('移除 0.jpg')).toBeVisible()
  await page.getByTitle('生成设置').click()
  await page.getByLabel('集数', { exact: true }).fill('1')
  await page.getByLabel('剧本编剧', { exact: true }).selectOption('harness')
  await page.getByLabel('美术统筹', { exact: true }).selectOption('antigravity')
  await page.getByLabel('分镜导演', { exact: true }).selectOption('harness')
  await click('完成')
  await click('生成大纲')
  await expect(page.getByText(/DeepSeek Harness 仅支持文字/)).toBeVisible()
  await files.setInputFiles({ name: '参考.txt', mimeType: 'text/plain', buffer: Buffer.from('冬夜的候车室') })
  await expect(page.getByTitle('移除 参考.txt')).toBeVisible()
  await click('生成大纲')
  const dialog = page.getByRole('dialog', { name: '确认制作' })
  await expect(dialog).toContainText('登录待验证')
  await expect(dialog).toContainText('不发送图片或视频')
  expect(requests).toEqual(['/api/status'])
  await click('确认生成')
  await click('生成第 1 集正文')
  await click('确认生成')
  await click('分析剧本')
  await expect(dialog).toContainText('Antigravity')
  await click('确认生成')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('确认生成')
  await expect(page.getByRole('button', { name: '编辑分镜' })).toBeVisible()
  await expect
    .poll(() => calls.map((c) => c.provider))
    .toEqual(['harness', 'harness', 'antigravity', 'harness', 'harness'])
  for (const call of calls.slice(0, 2)) expect(call.prompt).toContain('冬夜的候车室')
  for (const call of calls) {
    expect(call.refs).toEqual([])
    expect(call.prompt).not.toMatch(/0\.jpg|data:image/)
  }
  expect(requests).not.toContain('/api/login')
})
