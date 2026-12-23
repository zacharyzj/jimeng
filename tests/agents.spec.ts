import { test, expect } from '@playwright/test'

test('后台分析完成后只在对应项目内询问造型，取消请求不改动剧本', async ({ page }) => {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  await page.route('**/api/**', async (route) => {
    const url = route.request().url()
    if (url.endsWith('/status'))
      return route.fulfill({
        json: {
          value: {
            providers: { codex: { ready: true }, gemini: { ready: false }, deepseek: { ready: true } },
            models: {},
            keys: {},
          },
        },
      })
    if (!url.endsWith('/text')) return route.abort()
    calls++
    if (calls === 1) await wait
    if (calls === 2) {
      await page.getByRole('button', { name: '停止', exact: true }).click()
      return route.abort()
    }
    return route.fulfill({
      json: {
        value: JSON.stringify({
          assets: [{ kind: 'scene', name: '码头', description: '薄雾', episodes: [1] }],
        }),
      },
    })
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  await page.goto('/')
  await click('上传剧本')
  await click('粘贴文本')
  await page.getByLabel('剧本原文').fill('第一集 照片\n林晚：码头在这里。')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('美术统筹', { exact: true }).selectOption('deepseek')
  await click('完成')
  await click('进入画布')
  await click('分析剧本')
  await click('确认生成')
  await click('返回工作室')
  release()
  await expect(page.locator('.top-tab .spin')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.locator('.project-card').first().click()
  await click('确认形式')
  await click('重新分析剧本')
  await click('确认生成')
  await expect(page.getByText('已停止任务。', { exact: true })).toBeVisible()
  await expect(page.getByText('码头', { exact: true })).toBeVisible()
  expect(calls).toBe(2)
})

test('按分工确认调用，项目记忆、参考图与修改意见传给相应模型', async ({ page }) => {
  const calls: { provider: string; prompt: string; refs: unknown[] }[] = []
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status')
      return route.fulfill({
        json: {
          value: {
            keys: {},
            models: {},
            providers: {
              codex: { ready: true, cli: true },
              gemini: { ready: true, api: true },
              deepseek: { ready: true, api: true },
            },
          },
        },
      })
    if (path !== '/api/text') return route.abort()
    const body = route.request().postDataJSON()
    calls.push(body)
    const responses = [
      { title: '最后一班船', episodes: [{ title: '返航', outline: '林晚把信交给陈屿。' }] },
      { body: '场1-1 夜 外 渡轮码头\n出场人物：林晚\n林晚：船还没开。' },
      {
        assets: [
          { name: '林晚', kind: 'character', variant: '雨衣', description: '穿黄色雨衣', episodes: [1] },
        ],
      },
      {
        shots: [
          {
            scene: '渡轮码头',
            characters: ['林晚'],
            camera: '近景',
            description: '手捏着车票',
            dialogue: '船还没开。',
            seconds: 4,
          },
        ],
      },
    ]
    return route.fulfill({ json: { value: JSON.stringify(responses[calls.length - 1]) } })
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  await page.goto('/')
  await page.getByLabel('创作构想').fill('渔村的信')
  await page.locator('.composer input[type=file]').setInputFiles('public/styles/0.jpg')
  await expect(page.getByTitle('移除 0.jpg')).toBeVisible()
  await page.getByTitle('生成设置').click()
  await page.getByLabel('面向观众').fill('推理爱好者')
  await page.getByLabel('集数', { exact: true }).fill('1')
  await page.getByLabel('剧本编剧', { exact: true }).selectOption('codex')
  await page.getByLabel('美术统筹', { exact: true }).selectOption('deepseek')
  await page.getByLabel('分镜导演', { exact: true }).selectOption('gemini')
  await click('完成')
  await click('生成大纲')
  await expect(page.getByRole('dialog', { name: '确认制作' })).toBeVisible()
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByLabel('第 1 集标题')).toHaveValue('返航')
  expect(calls[0].refs).toHaveLength(1)
  expect(calls[0].prompt).toContain('推理爱好者')
  await click('项目记忆')
  await page.getByLabel('记忆内容').fill('邮局的煤油灯')
  await click('保存记忆')
  await page.getByLabel('补充要求').fill('用反问开场')
  await click('生成第 1 集正文')
  await click('确认生成')
  await click('分析剧本')
  await click('确认生成')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('确认生成')
  await expect(page.getByRole('button', { name: '编辑分镜' })).toBeVisible()
  await expect
    .poll(() => calls.map((c) => c.provider))
    .toEqual(['codex', 'codex', 'deepseek', 'gemini', 'gemini'])
  expect(calls[1].prompt).toContain('用反问开场')
  expect(calls.slice(1, 4).every((c) => c.prompt.includes('邮局的煤油灯'))).toBeTruthy()
  expect(calls[4].prompt).not.toContain('邮局的煤油灯')
  expect(calls[4].prompt).toContain('分镜完成审查')
  expect(calls[2].refs).toHaveLength(0)
  expect(calls[3].prompt).toContain('穿黄色雨衣')
})

test('旧窗口的编辑不会覆盖新窗口的进度', async ({ page, context }) => {
  await page.goto('/')
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('上传剧本')
  await click('粘贴文本')
  await page.getByLabel('剧本原文').fill('第一集 旧稿\n林晚：船开了。')
  await click('进入画布')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  const other = await context.newPage()
  await other.goto('/')
  await other.locator('.project-card').first().click()
  await other.getByLabel('第 1 集标题').fill('新稿')
  await other.getByLabel('第 1 集标题').blur()
  await expect(other.getByText('已保存', { exact: true })).toBeVisible()
  await page.getByLabel('第 1 集标题').fill('另一个故事')
  await page.getByLabel('第 1 集标题').blur()
  await click('另存为副本')
  await expect(page.getByTitle('重命名项目')).toHaveText(/副本/)
  await page.reload()
  await expect(page.getByLabel('第 1 集标题')).toHaveValue('另一个故事')
  await other.reload()
  await expect(other.getByLabel('第 1 集标题')).toHaveValue('新稿')
})
