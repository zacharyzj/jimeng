import { expect, test, type Locator, type Page } from '@playwright/test'

const option = { name: '简化场景', exact: true }

async function studio(page: Page, text?: (prompt: string) => unknown) {
  const status = {
    providers: { codex: { ready: false }, deepseek: { ready: false }, gemini: { ready: true, api: true } },
    models: {},
    keys: {},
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
  await page.route('**/api/**', (route) => {
    if (new URL(route.request().url()).pathname === '/api/status')
      return route.fulfill({ json: { value: status } })
    if (text && new URL(route.request().url()).pathname === '/api/text')
      return route.fulfill({ json: { value: JSON.stringify(text(route.request().postDataJSON().prompt)) } })
    return route.abort()
  })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  const dialog = page.getByRole('dialog')
  return {
    click: (name: string) => page.getByRole('button', { name, exact: true }).click(),
    settings: () => page.getByTitle('生成设置').click(),
    video: dialog.getByLabel('视频生成', { exact: true }),
    simple: dialog.getByRole('checkbox', option),
    shortcut: page.getByRole('checkbox', option),
  }
}

test('简化场景默认关闭，仅本机 Wan 可设置，切换视频服务和重启后保留偏好', async ({ page }) => {
  const { click, settings, video, simple, shortcut } = await studio(page)
  await expect(shortcut).not.toBeChecked()
  await settings()
  await expect(video).toHaveValue('comfyui')
  await expect(simple).toBeEnabled()
  await expect(simple).not.toBeChecked()
  await simple.check()
  await video.selectOption('gemini')
  await expect(simple).toBeDisabled()
  await expect(simple).not.toBeChecked()
  await video.selectOption('demo')
  await expect(simple).toBeDisabled()
  await click('完成')
  await expect(shortcut).not.toBeVisible()

  await page.reload()
  await settings()
  await expect(video).toHaveValue('demo')
  await expect(simple).toBeDisabled()
  await video.selectOption('comfyui')
  await expect(simple).toBeEnabled()
  await expect(simple).toBeChecked()
  await click('完成')
  await expect(shortcut).toBeChecked()
  await shortcut.uncheck()
  await page.reload()
  await settings()
  await expect(video).toHaveValue('comfyui')
  await expect(simple).not.toBeChecked()
})

test('新项目继承首页偏好，剧本和分镜快捷开关与助手分工同步，项目修改不影响首页', async ({ page }) => {
  const { click, settings, video, simple, shortcut } = await studio(page)
  await settings()
  await simple.check()
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await page.getByLabel('剧本原文').fill('第 1 集 到站\n场1-1 日 内 候车室\n出场人物：林晚\n△ 林晚收起车票。')
  await click('进入画布')
  await click('剧本')
  await expect(shortcut).toBeChecked()
  await shortcut.uncheck()
  await click('助手分工')
  await expect(simple).not.toBeChecked()
  await simple.check()
  await video.selectOption('gemini')
  await expect(simple).toBeDisabled()
  await click('完成')
  await expect(shortcut).not.toBeVisible()
  await click('助手分工')
  await video.selectOption('comfyui')
  await expect(simple).toBeChecked()
  await click('完成')
  await expect(shortcut).toBeChecked()

  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await expect(shortcut).toBeChecked()
  await shortcut.uncheck()
  await click('剧本')
  await expect(shortcut).not.toBeChecked()
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('助手分工')
  await expect(video).toHaveValue('comfyui')
  await expect(simple).not.toBeChecked()
  await click('完成')
  await click('分镜')
  await expect(shortcut).not.toBeChecked()
  await click('返回工作室')
  await settings()
  await expect(simple).toBeChecked()
})

test('在确认制作时切换简化场景，真实提交的大纲、正文和分镜分别使用当前值', async ({ page }) => {
  const sent: string[] = []
  const { click, settings, simple } = await studio(page, (prompt) => {
    sent.push(prompt)
    return [
      { title: '末班车', episodes: [{ title: '出发', outline: '林晚找到车票。' }] },
      { body: '场1-1 日 内 车站\n出场人物：林晚\n△ 林晚举起车票。' },
      {
        shots: [
          {
            scene: '车站',
            characters: ['林晚'],
            camera: '固定近景',
            description: '林晚举起手里的票。',
            dialogue: '',
            seconds: 4,
          },
        ],
      },
    ][sent.length - 1]
  })
  await page.getByLabel('创作构想').fill('林晚找到了丢失的车票。')
  await settings()
  await page.getByLabel('集数', { exact: true }).fill('1')
  await simple.check()
  await page.getByLabel('剧本编剧', { exact: true }).selectOption('gemini')
  await page.getByLabel('分镜导演', { exact: true }).selectOption('gemini')
  await click('完成')
  await click('生成大纲')
  await expect(simple).toBeChecked()
  await click('确认生成')
  await click('生成第 1 集正文')
  await simple.uncheck()
  await click('确认生成')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await expect(simple).not.toBeChecked()
  await simple.check()
  await click('确认生成')
  await expect(page.getByRole('button', { name: '编辑分镜', exact: true })).toBeVisible()
  await expect.poll(() => sent.length).toBe(4)
  expect(sent[3]).toContain('执行分镜完成审查')
  expect(sent[0]).toContain('简化场景')
  expect(sent[1]).not.toContain('简化场景')
  expect(sent[2]).toContain('简化场景')
  expect(sent[2]).toContain('林晚举起车票。')
})

async function checkBadges(cards: Locator) {
  const text = '适配简单场景'
  const recommended = ['都市写实', '日系动画', '悬疑电影', '卡通雪地']
  const unmarked = ['古代宫廷', '东方奇幻', '未来科幻', '赛博霓虹动漫']
  await expect(cards).toHaveCount(recommended.length + unmarked.length)
  for (const name of recommended) {
    const badge = cards.filter({ hasText: name }).getByText(text, { exact: true })
    await expect(badge).toBeVisible()
    const inTopLeft = await badge.evaluate((el) => {
      const card = el.closest('.style-card')!.getBoundingClientRect()
      const tag = el.getBoundingClientRect()
      const left = tag.left - card.left
      const top = tag.top - card.top
      return (
        left >= 0 &&
        left < card.width / 4 &&
        top >= 0 &&
        top < card.height / 4 &&
        tag.right <= card.right &&
        tag.bottom <= card.bottom
      )
    })
    expect(inTopLeft, name + ' 应完整显示左上角标').toBe(true)
  }
  for (const name of unmarked) {
    const card = cards.filter({ hasText: name })
    await expect(card).toBeVisible()
    await expect(card).not.toContainText(text)
  }
}

test('首页和全部风格弹窗四款适用风格显示左上角标', async ({ page }) => {
  const { click } = await studio(page)
  await checkBadges(page.locator('.style-card'))
  await click('全部风格')
  const dialog = page.getByRole('dialog', { name: '选择画面风格' })
  await checkBadges(dialog.locator('.style-card'))
})
