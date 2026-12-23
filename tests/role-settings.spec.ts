import { expect, test, type Page } from '@playwright/test'

async function studio(page: Page, replies: unknown[] = []) {
  const catalog = {
    codex: [
      { id: 'writer-pro', label: 'Writer Pro', efforts: ['low', 'high', 'ultra', 'persistent'] },
      { id: 'writer-lite', label: 'Writer Lite', efforts: ['low'] },
      { id: 'fixed', label: 'Fixed', efforts: [] },
    ],
    antigravity: [{ id: 'gravity-studio', label: 'Gravity Studio', efforts: ['medium', 'max'] }],
    harness: [{ id: 'old-harness', label: 'DeepSeek', efforts: ['off', 'low'] }],
  }
  const state = {
    providers: {
      codex: { ready: true },
      antigravity: { ready: true },
      harness: { ready: true },
      gemini: { ready: false },
      deepseek: { ready: false },
    },
    models: { codexModel: 'my-custom-model' },
    keys: {},
    catalog,
  }
  const calls: { provider: string; model?: string; effort?: string }[] = []
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: state } })
    if (path !== '/api/text') return route.abort()
    calls.push(route.request().postDataJSON())
    const result = replies.shift()
    return route.fulfill({ json: { value: typeof result === 'string' ? result : JSON.stringify(result) } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  async function choose(role: string, provider: string, model: string, effort: string) {
    await field(role).selectOption(provider)
    await field(role + '模型').selectOption(model)
    await field(role + '思考强度').selectOption(effort)
  }
  return { catalog, calls, field, click, choose }
}

test('服务和模型控制可选档位，窄屏可用，工作室默认分工与项目分开保存', async ({ page }) => {
  const { field, click, choose, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  const model = field('剧本编剧模型')
  const effort = field('剧本编剧思考强度')
  await expect(model).toBeDisabled()
  await expect(effort).toBeDisabled()
  await choose('剧本编剧', 'codex', 'writer-pro', 'ultra')
  await expect(effort.locator('option')).toHaveText(['模型默认', '低', '高', '超强', '持续推理'])
  await model.selectOption('writer-lite')
  await expect(effort).toHaveValue('')
  await expect(effort.locator('option')).toHaveText(['模型默认', '低'])
  await model.selectOption('fixed')
  await expect(effort).toBeDisabled()
  await model.selectOption('my-custom-model')
  await expect(effort).toBeDisabled()
  await field('剧本编剧').selectOption('antigravity')
  await expect(model).toHaveValue('')
  await expect(effort).toBeDisabled()
  await choose('剧本编剧', 'codex', 'writer-pro', 'persistent')
  await choose('美术统筹', 'antigravity', 'gravity-studio', 'max')
  await choose('分镜导演', 'codex', 'writer-lite', 'low')
  await page.setViewportSize({ width: 360, height: 740 })
  await expect(field('分镜导演思考强度')).toBeVisible()
  expect(await page.getByRole('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth)).toBeTruthy()
  await page.setViewportSize({ width: 1440, height: 900 })
  // Reload with the dialog still open: choices should already be persisted.
  await page.reload()
  await page.getByTitle('生成设置').click()
  await expect(field('剧本编剧')).toHaveValue('codex')
  await expect(model).toHaveValue('writer-pro')
  await expect(effort).toHaveValue('persistent')
  await expect(field('美术统筹模型')).toHaveValue('gravity-studio')
  await expect(field('分镜导演思考强度')).toHaveValue('low')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await field('剧本原文').fill('第一集 月台\n林冬：列车来了。')
  await click('进入画布')
  await click('助手分工')
  await expect(effort).toHaveValue('persistent')
  await effort.selectOption('high')
  await field('美术统筹').selectOption('demo')
  await click('完成')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('助手分工')
  await expect(effort).toHaveValue('high')
  await expect(field('美术统筹')).toHaveValue('demo')
  await expect(field('美术统筹模型')).toHaveValue('')
  await click('完成')
  await click('返回工作室')
  await page.getByTitle('生成设置').click()
  await expect(effort).toHaveValue('persistent')
  await expect(field('美术统筹思考强度')).toHaveValue('max')
  expect(calls).toHaveLength(0)
})

test('编剧示例、大纲、正文、分析和分镜分别传递对应角色的模型与强度', async ({ page }) => {
  const idea = '请写《月台》，讲述林冬在车站发现另一条时间线的故事。'
  const { field, click, choose, calls } = await studio(page, [
    idea,
    { title: '月台', episodes: [{ title: '重逢', outline: '冬夜，林冬在车站等父亲。' }] },
    { body: '场1 夜 外 车站\n林冬：列车来了。' },
    { assets: [{ name: '车站', kind: 'scene', description: '夜色', episodes: [1] }] },
    {
      shots: [
        { scene: '车站', characters: [], camera: '全景', description: '火车进站', dialogue: '', seconds: 4 },
      ],
    },
  ])
  await page.getByTitle('生成设置').click()
  await field('集数').fill('1')
  await choose('剧本编剧', 'codex', 'writer-pro', 'high')
  await choose('美术统筹', 'antigravity', 'gravity-studio', 'medium')
  await choose('分镜导演', 'codex', 'writer-lite', 'low')
  await click('完成')
  await click('试试示例')
  await expect(page.getByRole('dialog')).toContainText('Writer Pro · 思考强度 高')
  await click('生成提示词')
  await expect(field('创作构想')).toHaveValue(idea)
  await click('生成大纲')
  await expect(page.getByRole('dialog')).toContainText('Writer Pro · 思考强度 高')
  await click('确认生成')
  await click('生成第 1 集正文')
  await click('确认生成')
  await click('分析剧本')
  await click('确认生成')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('确认生成')
  await expect(page.getByRole('button', { name: '编辑分镜' })).toBeVisible()
  const writer = ['codex', 'writer-pro', 'high']
  await expect
    .poll(() => calls.map((c) => [c.provider, c.model, c.effort]))
    .toEqual([
      writer,
      writer,
      writer,
      ['antigravity', 'gravity-studio', 'medium'],
      ['codex', 'writer-lite', 'low'],
      ['codex', 'writer-lite', 'low'],
    ])
})

test('模型列表变化时保留已存选择并提示修正，临时切换示例编剧不沿用其他服务参数', async ({ page }) => {
  const { field, click, choose, catalog, calls } = await studio(page, [
    '《重逢》车站里有一座走得特别慢的钟。',
  ])
  await page.getByTitle('生成设置').click()
  await choose('剧本编剧', 'codex', 'writer-pro', 'high')
  catalog.codex.shift()
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await expect(field('剧本编剧模型')).toHaveValue('writer-pro')
  await expect(field('剧本编剧思考强度')).toHaveValue('high')
  await expect(page.getByRole('dialog')).toContainText('请重新选择模型或思考强度')
  await click('完成')
  await click('试试示例')
  await expect(page.getByRole('button', { name: '生成提示词' })).toBeDisabled()
  await field('本次编剧').selectOption('antigravity')
  await click('生成提示词')
  await expect(field('创作构想')).toHaveValue(/《重逢》/)
  expect(calls[0].provider).toBe('antigravity')
  expect(calls[0]).not.toHaveProperty('model')
  expect(calls[0]).not.toHaveProperty('effort')
})

test('Harness 已保存模型不在列表中时，使用默认强度也需要重新选择', async ({ page }) => {
  const { field, click, catalog, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  await field('剧本编剧').selectOption('harness')
  await field('剧本编剧模型').selectOption('old-harness')
  catalog.harness.shift()
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await field('创作构想').fill('车站里有一座走得特别慢的钟。')
  await click('生成大纲')
  await expect(field('剧本编剧模型')).toHaveValue('old-harness')
  await expect(page.getByRole('dialog')).toContainText('请重新选择模型或思考强度')
  await field('剧本编剧模型').selectOption('')
  await expect(page.getByRole('dialog')).not.toContainText('请重新选择模型或思考强度')
  expect(calls).toHaveLength(0)
})
