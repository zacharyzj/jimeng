import { test, expect } from '@playwright/test'
import type { Connections } from '../src/api.ts'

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

test('重启时只恢复自定义模型和 CLI 偏好，密钥不落盘也不会自动提交', async ({ page }) => {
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
