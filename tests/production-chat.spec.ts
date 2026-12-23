import { expect, test } from '@playwright/test'

test('美术和导演分别讨论资产与镜头，视频返工在单独确认后只提交当前镜头', async ({ page }) => {
  const art = { provider: 'antigravity', model: 'art-pro', effort: 'medium' }
  const director = { provider: 'codex', model: 'director-pro', effort: 'high' }
  const status = {
    providers: {
      antigravity: { ready: true, cli: true },
      codex: { ready: true, cli: true },
      deepseek: { ready: false },
      gemini: { ready: true, api: true },
    },
    catalog: {
      antigravity: [{ id: art.model, label: 'Art Pro', efforts: ['medium', 'max'] }],
      codex: [{ id: director.model, label: 'Director Pro', efforts: ['low', 'high'] }],
    },
    models: {},
    keys: {},
  }
  const assets = [
    { kind: 'character', name: '林晚', variant: '雨衣', description: '黄色雨衣', episodes: [1] },
    { kind: 'scene', name: '渡轮码头', description: '浓雾中的栈桥', episodes: [1] },
  ]
  const shots = [
    {
      scene: '渡轮码头',
      characters: [],
      camera: '远景固定',
      description: '雾中传来汽笛声。',
      dialogue: '',
      seconds: 3,
    },
    {
      scene: '渡轮码头',
      characters: ['林晚'],
      camera: '中景平视',
      description: '林晚回头望向渡轮。',
      dialogue: '林晚：船还没开！',
      seconds: 5,
    },
  ]
  const description = '林晚穿着深蓝色雨衣，袖口有银色反光条。'
  const camera = '由中景缓慢推向面部特写'
  const videoPrompt = '一阵海风吹起衣摆，镜头平稳前移，最后一秒停在林晚的眼睛上。'
  const replies = [
    { assets },
    { reply: '调整雨衣配色。', edits: [{ asset: 1, description }] },
    { shots },
    {
      reviews: shots.map((_, i) => ({
        number: i + 1,
        expression: '眼神有目标',
        speech: '短句自然',
        lips: '核对闭唇',
        sound: '海风留出人声空间',
        continuity: '轴线一致',
        issues: [],
      })),
    },
    { reply: '强调林晚的神情。', edits: [{ shot: 2, camera }] },
    { reply: '补上风吹衣摆的动态细节。', edits: [{ shot: 2, videoPrompt }] },
  ]
  const textCalls: { prompt: string }[] = []
  const renders: { path: string; prompt: string }[] = []
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: status } })
    if (path === '/api/text') {
      textCalls.push(route.request().postDataJSON())
      return route.fulfill({ json: { value: JSON.stringify(replies.shift()) } })
    }
    if (path !== '/api/video' && path !== '/api/image') return route.abort()
    renders.push({ path, ...route.request().postDataJSON() })
    return route.fulfill({ status: 503, json: { error: '模拟服务停止生成' } })
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const dialog = page.getByRole('dialog')
  async function preview(role: string, message: string, change: string) {
    const previous = textCalls.length
    await field('补充要求').fill(message)
    await button('发送给' + role).click()
    await expect(button('确认发送')).toBeVisible()
    expect(textCalls).toHaveLength(previous)
    await button('确认发送').click()
    await button('预览修改').last().click()
    await expect(dialog).toContainText(change)
    expect(textCalls).toHaveLength(previous + 1)
    expect(textCalls[previous]).toMatchObject({ ...(role === '美术' ? art : director), refs: [] })
    expect(textCalls[previous].prompt).toContain(message)
    expect(renders).toHaveLength(0)
  }

  await page.goto('/')
  await button('本地工作区').waitFor()
  await button('上传剧本').click()
  await button('粘贴文本').click()
  await field('剧本原文').fill('第 1 集 海风\n场1 夜 外 渡轮码头\n△ 林晚回头望向渡轮。\n林晚：船还没开！')
  await page.getByTitle('生成设置').click()
  await field('美术统筹').selectOption(art.provider)
  await field('美术统筹模型').selectOption(art.model)
  await field('美术统筹思考强度').selectOption(art.effort)
  await field('分镜导演').selectOption(director.provider)
  await field('分镜导演模型').selectOption(director.model)
  await field('分镜导演思考强度').selectOption(director.effort)
  await field('图片生成').selectOption('gemini')
  await field('视频生成').selectOption('gemini')
  await button('完成').click()
  await button('进入画布').click()
  await button('分析剧本').click()
  await button('确认生成').click()
  await button('确认形式').click()

  const cards = page.locator('.pr-card')
  await expect(cards).toHaveCount(2)
  await cards.first().getByRole('button', { name: '与美术讨论' }).click()
  await preview('美术', '把雨衣改成深蓝色，袖口加反光条。', description)
  await expect(cards.first()).toContainText(assets[0].description)
  await button('应用修改').click()
  await expect(cards.first()).toContainText(description)
  await expect(cards.nth(1)).toContainText(assets[1].description)

  await button('分镜').click()
  await button('生成第 1 集分镜').click()
  // This case exercises discussion and retakes without paying for storyboard art.
  const sync = dialog.getByRole('checkbox', { name: '同步生成首帧和关键帧' })
  await expect(sync).toBeChecked()
  await sync.uncheck()
  await button('确认生成').click()
  await button('编辑分镜').click()
  expect(textCalls[2].prompt).toContain(description)
  expect(textCalls[3].prompt).toContain('分镜完成审查')
  await page.locator('.shot-audit summary').click()
  await expect(page.locator('.shot-audit')).toContainText('海风留出人声空间')
  const strip = page.locator('.pr-strip button')
  const detail = page.locator('.pr-script')
  await expect(strip).toHaveCount(2)
  await strip.nth(1).click()
  await preview('导演', '这里慢慢推到特写。', camera)
  await expect(detail).toContainText(shots[1].camera)
  await button('应用修改').click()
  await expect(detail).toContainText(camera)
  await strip.first().click()
  await expect(detail).toContainText(shots[0].camera)
  await strip.nth(1).click()
  await button('视频返工').click()
  await preview('视频导演', '让海风吹动衣摆，结尾定格。', videoPrompt)
  expect(textCalls[5].prompt).toContain(camera)
  await button('应用并生成视频').click()
  await expect(dialog).toContainText('Gemini')
  await expect(button('确认生成')).toBeVisible()
  expect(renders).toHaveLength(0)
  await button('确认生成').click()
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(renders).toHaveLength(1)
  expect(renders[0]).toMatchObject({ path: '/api/video', provider: 'gemini', seconds: shots[1].seconds })
  expect(renders[0].prompt).toContain(videoPrompt)
  expect(textCalls).toHaveLength(6)
})
