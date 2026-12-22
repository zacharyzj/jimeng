import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { presets } from '../src/project.ts'

async function studio(page: Page, ready: string[], respond: (route: Route, call: number) => Promise<void>) {
  const calls: { provider: string; prompt: string; refs: unknown[] }[] = []
  const providers = Object.fromEntries(
    ['codex', 'gemini', 'deepseek'].map((id) => [id, { ready: ready.includes(id) }]),
  )
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: { providers, models: {}, keys: {} } } })
    if (path !== '/api/text') return route.abort()
    calls.push(route.request().postDataJSON())
    await respond(route, calls.length)
  })
  await page.goto('/')
  return {
    calls,
    click: (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 }),
    idea: page.getByLabel('创作构想'),
    writer: page.getByLabel('本次编剧'),
  }
}

test('试试示例经确认调用可用编剧，仅发送风格与创作设置，生成后可编辑', async ({ page }) => {
  const value = '请写《拾月》这部短剧，讲述一名少年在云海浮岛捞起第二个月亮的故事。'
  const { calls, click, idea, writer } = await studio(page, ['gemini'], (route) =>
    route.fulfill({ json: { value } }),
  )
  await click('东方奇幻')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('面向观众').fill('动画爱好者')
  await page.getByLabel('集数', { exact: true }).fill('8')
  await click('完成')
  await page.getByTitle('画面比例').click()
  await click('16:9')
  await page.locator('.composer input[type=file]').setInputFiles({
    name: '私人参考.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('仅供本地使用'),
  })
  await expect(page.getByTitle('移除 私人参考.txt')).toBeVisible()
  await click('试试示例')
  await expect(writer).toHaveValue('gemini')
  await expect(page.getByRole('dialog')).toContainText('可能产生费用')
  expect(calls).toHaveLength(0)
  await click('生成提示词')
  await expect(idea).toHaveValue(value)
  await idea.fill(value + '请在结尾留白。')
  await expect(page.locator('.style-card[aria-pressed=true]')).toHaveText('东方奇幻')
  await expect(page.getByTitle('移除 私人参考.txt')).toBeVisible()
  await expect(page.getByTitle('生成设置')).toContainText('离线演示')
  await expect(page.locator('.project-card')).toHaveCount(0)
  expect(calls).toHaveLength(1)
  const { provider, prompt, refs } = calls[0]
  expect(provider).toBe('gemini')
  expect(refs).toEqual([])
  for (const field of ['东方奇幻', presets[2].prompt, '动画爱好者', '8 集', '16:9'])
    expect(prompt).toContain(field)
  expect(prompt).not.toMatch(/私人参考|仅供本地使用|data:image/)
})

test('载入示例遵循当前编剧，自定义风格失败可重试，确认替换前保留构想', async ({ page }) => {
  const value = '《剪影》里的裁缝追踪一张会移动的剪纸。'
  const { calls, click, idea, writer } = await studio(page, ['codex', 'deepseek'], (route, call) =>
    call === 1
      ? route.fulfill({ status: 500, json: { error: '模型暂不可用' } })
      : route.fulfill({ json: { value } }),
  )
  await click('全部风格')
  await click('自定义风格')
  await page.getByLabel('风格名称').fill('剪纸')
  await page.getByLabel('风格提示词').fill('绛红纸片与金色剪影')
  await page.locator('.style-upload input').setInputFiles('public/styles/0.jpg')
  await click('保存并使用')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('剧本编剧', { exact: true }).selectOption('deepseek')
  await click('完成')
  await idea.fill('私有构想')
  await click('载入示例')
  await expect(writer).toHaveValue('deepseek')
  await click('生成提示词')
  await expect(page.getByRole('alert')).toHaveText('模型暂不可用')
  await expect(idea).toHaveValue('私有构想')
  await click('重试')
  await expect(page.getByRole('dialog')).toContainText(value)
  await expect(idea).toHaveValue('私有构想')
  await click('替换创作构想')
  await expect(idea).toHaveValue(value)
  expect(calls).toHaveLength(2)
  for (const { provider, prompt, refs } of calls) {
    expect(provider).toBe('deepseek')
    expect(prompt).toContain('剪纸')
    expect(prompt).toContain('绛红纸片与金色剪影')
    expect(prompt).not.toMatch(/私有构想|data:image/)
    expect(refs).toEqual([])
  }
})

test('取消编剧请求后，迟到的响应不会覆盖新输入', async ({ page }) => {
  let late!: Route
  const { calls, click, idea } = await studio(page, ['codex'], async (route) => {
    late = route
  })
  await click('试试示例')
  await click('生成提示词')
  await expect.poll(() => calls.length).toBe(1)
  const stopped = page.waitForEvent('requestfailed', (req) => req.url().endsWith('/api/text'))
  await click('取消生成')
  await idea.fill('取消后填写的新构想')
  await late.fulfill({ json: { value: '已取消的示例' } })
  await stopped
  await expect(idea).toHaveValue('取消后填写的新构想')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('未连接编剧时可设置模型或使用本地示例，不产生模型调用', async ({ page }) => {
  const { calls, click, idea, writer } = await studio(page, [], (route) => route.abort())
  await click('未来科幻')
  await click('试试示例')
  await expect(writer).toHaveValue('demo')
  await click('模型接入设置')
  const settings = page.getByRole('dialog', { name: '模型接入设置' })
  await settings.getByRole('button', { name: '关闭', exact: true }).click()
  await writer.selectOption('gemini')
  await expect(page.getByRole('button', { name: '生成提示词', exact: true })).toBeDisabled()
  await writer.selectOption('demo')
  await click('使用离线示例')
  await expect(idea).toHaveValue(/《回声舱》/)
  expect(calls).toHaveLength(0)
})
