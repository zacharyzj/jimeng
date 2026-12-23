import { test, expect } from '@playwright/test'
import type { Connections } from '../src/api.ts'

test('桌面版打开本地路径紧邻工作区，窄窗口显示图标，打开失败会提示', async ({ page }) => {
  let desktop = true
  await page.addInitScript(() => {
    const bridge = new EventTarget()
    Object.assign(bridge, {
      postMessage(command: string) {
        if (command === 'open-project-folder')
          bridge.dispatchEvent(new MessageEvent('message', { data: 'project-folder-error' }))
      },
    })
    Object.defineProperty(Reflect.get(window, 'chrome'), 'webview', { value: bridge })
  })
  await page.route('**/api/status', (route) =>
    route.fulfill({ json: { value: { desktop, providers: {}, keys: {}, models: {} } } }),
  )
  await page.goto('/')
  const button = page.getByRole('button', { name: '打开本地路径' })
  await expect(button).toBeEnabled()
  await expect(button.locator('span')).toBeVisible()
  await expect(page.locator('.model-status + .project-folder')).toHaveCount(1)
  await page.locator('.tabbar').screenshot({ path: test.info().outputPath('toolbar.png') })
  await page.setViewportSize({ width: 880, height: 600 })
  await expect(button.locator('span')).toBeHidden()
  await expect(button).toBeInViewport()
  await button.click()
  await expect(page.getByRole('status')).toContainText('无法打开项目目录')
  await page.getByRole('button', { name: '本地工作区' }).click()
  await expect(page.getByRole('dialog', { name: '模型接入设置' })).toBeVisible()
  desktop = false
  await page.reload()
  await expect(page.getByRole('button', { name: '本地工作区' })).toBeVisible()
  await expect(button).toHaveCount(0)
})

test('模型接入 · 手动登录、刷新、修改模型和清除密钥', async ({ page }) => {
  const state: Connections = {
    providers: {
      codex: { ready: false, cli: true, detail: '请登录 Codex CLI' },
      gemini: { ready: false, cli: true, detail: '请登录 Gemini CLI' },
      deepseek: { ready: false, detail: '请配置 DeepSeek API Key' },
    },
    models: {},
    keys: { gemini: false, deepseek: false },
  }
  const saves: Record<string, string>[] = []
  const logins: string[] = []
  const unexpected: string[] = []
  // Intercept before navigation. No host login, API key change or model generation.
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const data = req.postDataJSON()
    if (path === '/api/login') {
      logins.push(data.provider)
      state.providers.codex = { ready: true, cli: true, detail: 'Codex CLI 已登录' }
      return route.fulfill({ json: { value: '请在浏览器完成登录。' } })
    }
    if (path === '/api/config') {
      if (data.videoModel === 'bad-model') {
        return route.fulfill({ status: 400, json: { error: '模型 ID 不正确。' } })
      }
      saves.push(data)
      if ('deepseekKey' in data) {
        state.keys.deepseek = !!data.deepseekKey
        state.providers.deepseek = {
          ready: state.keys.deepseek,
          api: state.keys.deepseek,
          detail: '请配置 DeepSeek API Key',
        }
      }
      if ('videoModel' in data) state.models.videoModel = data.videoModel
    } else if (path !== '/api/status') {
      unexpected.push(path)
      return route.abort()
    }
    return route.fulfill({ json: { value: state } })
  })

  await page.goto('/')
  const open = page.getByRole('button', { name: /模型接入/ }).first()
  const dialog = page.getByRole('dialog', { name: '模型接入设置' })
  const save = dialog.getByRole('button', { name: '保存设置' })
  const key = dialog.getByLabel('DeepSeek API Key')
  const videoModel = dialog.getByLabel('Gemini 视频')
  await open.click()
  await expect(dialog.getByText('请登录 Codex CLI')).toBeVisible()
  expect(logins).toEqual([])
  await dialog.getByRole('button', { name: '登录 Codex' }).click()
  await expect(dialog.getByRole('status')).toContainText('请在浏览器完成登录')
  await dialog.getByRole('button', { name: '刷新状态' }).click()
  await expect(dialog.getByText('Codex CLI 已登录')).toBeVisible()
  await expect(key).toHaveAttribute('type', 'password')
  await key.fill('fake-test-key')
  await dialog.getByText('自定义模型 ID').click()
  await videoModel.fill('bad-model')
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('模型 ID 不正确')
  await videoModel.fill('test-video')
  await save.click()
  await expect(dialog).not.toBeVisible()
  expect(saves).toEqual([{ deepseekKey: 'fake-test-key', videoModel: 'test-video' }])

  await open.click()
  await expect(key).toHaveValue('')
  await dialog.getByText('自定义模型 ID').click()
  await expect(videoModel).toHaveValue('test-video')
  const clear = dialog.getByRole('button', { name: '清除 DeepSeek 密钥', exact: true })
  await clear.click()
  await expect(key).toBeDisabled()
  await dialog.getByRole('button', { name: '撤销清除 DeepSeek 密钥' }).click()
  await expect(key).toBeEnabled()
  await clear.click()
  await save.click()
  await expect(dialog).not.toBeVisible()
  expect(saves[1]).toEqual({ deepseekKey: '' })
  expect(logins).toEqual(['codex'])
  expect(unexpected).toEqual([])
})

test('重启时恢复自定义模型和 CLI 偏好，密钥不落盘也不会自动提交', async ({ page }) => {
  const requests: Record<string, unknown>[] = []
  const initial = {
    providers: {
      codex: { ready: false },
      deepseek: { ready: false },
      gemini: { ready: true, cli: true },
    },
    models: {},
    keys: {},
  }
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: initial } })
    if (path !== '/api/config') return route.abort()
    const data = route.request().postDataJSON()
    requests.push(data)
    return route.fulfill({
      json: {
        value: {
          ...initial,
          preferGeminiCli: data.preferGeminiCli,
          models: { geminiModel: data.geminiModel },
          keys: { gemini: !!data.geminiKey },
        },
      },
    })
  })
  await page.goto('/')
  const open = page.getByRole('button', { name: '本地工作区' })
  await open.click()
  await page.getByLabel('Gemini API Key').fill('fake-temporary-key')
  await page.getByLabel('文本始终使用 Gemini CLI 登录').check()
  await page.getByText('自定义模型 ID').click()
  await page.getByLabel('Gemini 文本', { exact: true }).fill('my-test-model')
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('fake-temporary-key')
  await page.reload()
  await open.click()
  await expect(page.getByLabel('文本始终使用 Gemini CLI 登录')).toBeChecked()
  await expect(page.getByLabel('Gemini API Key')).toHaveValue('')
  expect(requests).toEqual([
    { geminiKey: 'fake-temporary-key', geminiModel: 'my-test-model', preferGeminiCli: true },
    { geminiModel: 'my-test-model', preferGeminiCli: true },
  ])
})

test('升级后原先较短的等待上限恢复为 60 分钟，保留模型和 CLI 偏好', async ({ page }) => {
  const requests: Record<string, unknown>[] = []
  await page.addInitScript(() => {
    localStorage.setItem(
      'muxu.service-models.v1',
      JSON.stringify({
        textTimeoutMinutes: 30,
        preferGeminiCli: true,
        geminiModel: 'my-old-model',
      }),
    )
  })
  await page.route('**/api/config', (route) => {
    const input = route.request().postDataJSON()
    requests.push(input)
    return route.fulfill({
      json: {
        value: {
          providers: {
            codex: { ready: false },
            deepseek: { ready: false },
            gemini: { ready: true, cli: true },
          },
          models: { geminiModel: input.geminiModel },
          preferGeminiCli: input.preferGeminiCli,
          textTimeoutMinutes: input.textTimeoutMinutes ?? 60,
          keys: {},
        },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).click()
  await expect(page.getByLabel('文本始终使用 Gemini CLI 登录')).toBeChecked()
  await expect(page.getByLabel('文本任务等待上限')).toHaveValue('60')
  expect(requests).toEqual([{ preferGeminiCli: true, geminiModel: 'my-old-model' }])
})

test('文本任务等待上限按分钟保存并在重启后恢复，默认值不额外提交', async ({ page }) => {
  const requests: Record<string, unknown>[] = []
  let minutes = 60
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/config') {
      const data = route.request().postDataJSON()
      requests.push(data)
      if ('textTimeoutMinutes' in data) minutes = data.textTimeoutMinutes
    } else if (path !== '/api/status') return route.abort()
    return route.fulfill({
      json: {
        value: {
          providers: { codex: { ready: false }, deepseek: { ready: false }, gemini: { ready: false } },
          models: {},
          keys: {},
          textTimeoutMinutes: minutes,
        },
      },
    })
  })
  const open = page.getByRole('button', { name: '本地工作区' })
  const select = page.getByLabel('文本任务等待上限', { exact: true })
  async function save() {
    await page.getByRole('button', { name: '保存设置' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await page.goto('/')
  await open.click()
  await expect(select).toHaveValue('60')
  await expect(select.locator('option')).toHaveText([
    '10 分钟',
    '20 分钟',
    '30 分钟',
    '45 分钟',
    '60 分钟（默认）',
  ])
  await expect(page.getByRole('dialog')).toContainText('每集独立计时')
  await save()
  expect(requests).toEqual([{}])
  await open.click()
  await select.selectOption('45')
  await save()
  minutes = 60
  await page.reload()
  await open.click()
  await expect(select).toHaveValue('45')
  expect(requests).toEqual([{}, { textTimeoutMinutes: 45 }, { textTimeoutMinutes: 45 }])
  await select.selectOption('60')
  await save()
  await page.reload()
  await open.click()
  await expect(select).toHaveValue('60')
  expect(requests.slice(3)).toEqual([{ textTimeoutMinutes: 60 }])
})
