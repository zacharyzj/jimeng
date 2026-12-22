import { expect, test, type Page } from '@playwright/test'

const assets = [
  { kind: 'character', name: '林晚', variant: '雨衣', description: '红色雨衣', episodes: [1, 2] },
  { kind: 'character', name: '林晚', variant: '便装', description: '蓝色外套', episodes: [2] },
  { kind: 'character', name: '小青', description: '售票员制服', episodes: [1] },
  { kind: 'character', name: '陈屿', description: '船长制服', episodes: [2] },
  { kind: 'scene', name: '渡轮码头', description: '雾中的栈桥', episodes: [1, 2] },
  { kind: 'scene', name: '船舱', description: '木质长椅', episodes: [2] },
  { kind: 'prop', name: '船票', description: '蓝色纸票', episodes: [1] },
]

async function openLibrary(page: Page) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 384
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'red'
    ctx.fillRect(0, 0, 256, 384)
    ctx.fillStyle = 'blue'
    ctx.fillRect(256, 0, 256, 384)
    return canvas.toDataURL('image/png')
  })
  const status = {
    providers: {
      codex: { ready: true, cli: true },
      deepseek: { ready: false },
      gemini: { ready: true, api: true },
    },
    keys: {},
    models: {},
  }
  const calls: { provider: string; prompt: string }[] = []
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: status } })
    if (path === '/api/text') return route.fulfill({ json: { value: JSON.stringify({ assets }) } })
    if (path !== '/api/image') return route.abort()
    calls.push(route.request().postDataJSON())
    return route.fulfill({ json: { value: png } })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await button('本地工作区').waitFor()
  await button('上传剧本').click()
  await button('粘贴文本').click()
  await page
    .getByLabel('剧本原文')
    .fill(
      '第 1 集 购票\n△ 渡轮码头，小青把船票递给穿雨衣的林晚。\n第 2 集 登船\n△ 林晚在码头脱下雨衣，穿着便装随陈屿走进船舱。',
    )
  await page.getByTitle('生成设置').click()
  await page.getByLabel('美术统筹', { exact: true }).selectOption('codex')
  await button('完成').click()
  await button('进入画布').click()
  await button('分析剧本').click()
  await button('确认生成').click()
  const portrait = page.getByRole('dialog', { name: '选择角色形象形式' })
  await portrait.getByRole('button', { name: /单人物立绘/ }).click()
  await portrait.getByLabel('图片生成', { exact: true }).selectOption('gemini')
  await button('确认形式').click()
  await expect(page.locator('.pr-card')).toHaveCount(assets.length)
  const batch = page.getByRole('dialog', { name: '批量生图' })
  const open = () => page.locator('.pr').getByRole('button', { name: '批量生图' }).click()
  const images = page.locator('.pr-card .pr-art img')
  async function generate(expected: string[], requests = expected.length) {
    await batch.getByRole('button', { name: '确认生成' }).click()
    await expect(images).toHaveCount(expected.length)
    await expect(button('停止')).toHaveCount(0)
    const titles = await images.evaluateAll((items) => items.map((img) => img.getAttribute('alt')))
    expect(titles.sort()).toEqual([...expected].sort())
    expect(calls).toHaveLength(requests)
    expect(calls.every((call) => call.provider === 'gemini')).toBe(true)
  }
  return { calls, button, batch, open, images, generate }
}

test('助手先做第 1 集，确认继续后只补第 2 集缺少的角色造型和场景', async ({ page }) => {
  const { calls, button, batch, generate } = await openLibrary(page)
  await button('先做第 1 集').click()
  await expect(batch.getByLabel('生成集数')).toHaveValue('1')
  await expect(batch.getByLabel('包含场景和道具')).toBeChecked()
  expect(calls).toHaveLength(0)
  const first = ['林晚 · 雨衣', '小青', '渡轮码头', '船票']
  await generate(first)
  await button('制作分镜').click()
  await expect(button('生成第 1 集分镜')).toBeVisible()
  await button('制作资产库').click()
  await expect(page.getByLabel('资产查看范围')).toHaveValue('1')
  await button('继续第 2 集').click()
  await expect(batch.getByLabel('生成集数')).toHaveValue('2')
  expect(calls).toHaveLength(first.length)
  await generate(['林晚 · 雨衣', '林晚 · 便装', '陈屿', '渡轮码头', '船舱'], assets.length)
  const second = calls.slice(first.length).map((call) => call.prompt)
  for (const text of ['蓝色外套', '船长制服', '木质长椅'])
    expect(second.some((prompt) => prompt.includes(text))).toBe(true)
})

test('按角色补齐个人造型，按集只选角色，最后全部生成仅补缺图', async ({ page }) => {
  const { batch, open, generate } = await openLibrary(page)
  await open()
  await batch.getByRole('button', { name: '按角色生成' }).click()
  await batch.getByLabel('生成角色').selectOption('林晚')
  const outfits = ['林晚 · 雨衣', '林晚 · 便装']
  await generate(outfits)
  await open()
  await batch.getByRole('button', { name: '按集生成' }).click()
  await batch.getByLabel('生成集数').selectOption('2')
  await batch.getByLabel('包含场景和道具').uncheck()
  await generate([...outfits, '陈屿'])
  await open()
  await batch.getByRole('button', { name: '全部生成' }).click()
  await batch.getByLabel('包含场景和道具').check()
  await generate([...outfits, '陈屿', '小青', '渡轮码头', '船舱', '船票'])
})

test('每人一张只给尚无图片的角色各生成一套，跳过场景和道具', async ({ page }) => {
  const { batch, open, images, button, generate } = await openLibrary(page)
  await button('生成图片').first().click()
  await button('确认生成').click()
  await expect(images).toHaveCount(1)
  await expect(images).toHaveAttribute('alt', '林晚 · 雨衣')
  await open()
  await batch.getByRole('button', { name: '全部生成' }).click()
  await batch.getByRole('button', { name: '每人一张' }).click()
  await generate(['林晚 · 雨衣', '陈屿', '小青'])
})

test('仅做本集角色后沿用范围，后续集不受待制作的场景和道具阻塞', async ({ page }) => {
  const { button, batch, generate } = await openLibrary(page)
  await button('先做第 1 集').click()
  await batch.getByLabel('包含场景和道具').uncheck()
  await generate(['林晚 · 雨衣', '小青'])
  await button('继续第 2 集').click()
  await expect(batch.getByLabel('包含场景和道具')).not.toBeChecked()
  await expect(batch).toContainText('预计 2 次生成')
  await generate(['林晚 · 雨衣', '林晚 · 便装', '陈屿'], 4)
  await page.getByLabel('资产查看范围').selectOption('all')
  await expect(page.locator('.pr-card .pr-art img')).toHaveCount(4)
})

test('试生成只调用一组，继续选择时记住排除项；窄屏可访问完整清单和提交按钮', async ({ page }) => {
  const { button, open, batch, calls, images } = await openLibrary(page)
  await open()
  await button('全部生成').click()
  await button('两套合图').click()
  await expect(batch).toContainText('预计 6 次生成')
  await batch.getByLabel('船票').uncheck()
  await expect(batch).toContainText('预计 5 次生成')
  await batch.screenshot({ path: test.info().outputPath('paired.png') })
  await button('先看一组').click()
  const preview = page.getByRole('dialog', { name: '查看试生成效果' })
  await expect(preview.locator('img')).toHaveCount(2)
  expect(calls).toHaveLength(1)
  await button('继续选择').click()
  await expect(batch.getByLabel('船票')).not.toBeChecked()
  await expect(batch).toContainText('预计 4 次生成')
  await page.setViewportSize({ width: 390, height: 740 })
  await expect(batch).toBeVisible()
  expect(await batch.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy()
  await batch.getByRole('button', { name: '确认生成' }).scrollIntoViewIfNeeded()
  await expect(batch.getByRole('button', { name: '确认生成' })).toBeInViewport()
  await batch.getByRole('button', { name: '关闭' }).click()
  await expect(images).toHaveCount(2)
  expect(calls).toHaveLength(1)
})

test('一集生成中途停止后重开，已完成的图片不重复请求', async ({ page }) => {
  const { button, batch, calls, images, generate } = await openLibrary(page)
  let request = 0
  await page.route('**/api/image', async (route) => {
    if (++request !== 2) return route.fallback()
    await expect(images).toHaveCount(1)
    await button('停止').click()
    await route.abort()
  })
  await button('先做第 1 集').click()
  await button('确认生成').click()
  await expect(button('继续第 1 集')).toBeVisible()
  await expect(images).toHaveCount(1)
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await button('制作资产库').click()
  await button('继续第 1 集').click()
  await expect(batch).toContainText('预计 3 次生成')
  await generate(['林晚 · 雨衣', '小青', '渡轮码头', '船票'])
  expect(calls.filter((call) => call.prompt.includes('红色雨衣'))).toHaveLength(1)
})

test('同一角色两套合图只请求一次，左右立绘分别保存到对应造型', async ({ page }) => {
  const { batch, open, generate, images, calls } = await openLibrary(page)
  await open()
  await batch.getByRole('button', { name: '按角色生成' }).click()
  await batch.getByLabel('生成角色').selectOption('林晚')
  await batch.getByRole('button', { name: '两套合图' }).click()
  expect(calls).toHaveLength(0)
  await generate(['林晚 · 雨衣', '林晚 · 便装'], 1)
  expect(calls[0].prompt).toContain('红色雨衣')
  expect(calls[0].prompt).toContain('蓝色外套')
  const colors = await images.evaluateAll(async (items: HTMLImageElement[]) => {
    const ctx = document.createElement('canvas').getContext('2d')!
    return Promise.all(
      items.map(async (img) => {
        await img.decode()
        ctx.drawImage(img, 0, 0, 4, 1)
        const pixel = (x: number) => {
          const [red, green, blue] = ctx.getImageData(x, 0, 1, 1).data
          if (red > 230 && green < 20 && blue < 20) return 'red'
          if (blue > 230 && green < 20 && red < 20) return 'blue'
          return 'other'
        }
        return [pixel(0), pixel(3)]
      }),
    )
  })
  expect(colors).toEqual([
    ['red', 'red'],
    ['blue', 'blue'],
  ])
})
