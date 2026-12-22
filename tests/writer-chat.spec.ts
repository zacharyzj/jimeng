import { expect, test, type Page, type Route } from '@playwright/test'

const lines = Array.from({ length: 12 }, (_, i) => `林冬：这是第${i + 1}张车票。`)
const script = lines.map((line, i) => `第${i + 1}集 月台${i + 1}\n△ 风起。\n${line}\n△ 灯灭。`).join('\n')
const writer = { provider: 'antigravity', model: 'writer-pro', effort: 'max' }

async function openScript(page: Page, respond: (route: Route, turn: number) => Promise<void>) {
  const calls: { prompt: string }[] = []
  const state = {
    providers: {
      antigravity: { ready: true },
      codex: { ready: true },
      gemini: { ready: false },
      deepseek: { ready: false },
    },
    catalog: { antigravity: [{ id: writer.model, label: 'Writer Pro', efforts: ['medium', 'max'] }] },
    models: {},
    keys: {},
  }
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: state } })
    if (path !== '/api/text') return route.abort()
    calls.push(route.request().postDataJSON())
    return respond(route, calls.length)
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const field = (name: string) => page.getByLabel(name, { exact: true })
  await page.goto('/')
  await button('本地工作区').waitFor()
  await button('上传剧本').click()
  await button('粘贴文本').click()
  await field('剧本原文').fill(script)
  await page.getByTitle('生成设置').click()
  await field('剧本编剧').selectOption(writer.provider)
  await field('剧本编剧模型').selectOption(writer.model)
  await field('剧本编剧思考强度').selectOption(writer.effort)
  await field('美术统筹').selectOption('codex')
  await button('完成').click()
  await button('进入画布').click()
  return {
    calls,
    button,
    chat: field('补充要求'),
    feed: page.locator('.feed'),
    chapter: field('切换章节'),
    body: page.getByLabel('在这里写下场景', { exact: false }),
  }
}

function expectEpisodes(calls: { prompt: string }[], episodes: number[]) {
  expect(calls).toHaveLength(episodes.length)
  for (const [i, call] of calls.entries()) {
    expect(call).toMatchObject({ ...writer, refs: [] })
    expect(call.prompt).toMatch(/"当前集"\s*:/)
    expect(lines.filter((line) => call.prompt.includes(line))).toEqual([lines[episodes[i] - 1]])
  }
}

function reviewResult(episode: number, reply = `第 ${episode} 集审阅结果`) {
  return { reply, summary: `第 ${episode} 集要点`, edits: [] }
}

test('编剧逐集审阅 12 集，追问只改第 2 集，确认及刷新后保留对话与正文', async ({ page }, info) => {
  const review = '第二集可以提前埋下末班车的伏笔。'
  const followUp = '按这条建议只改第2集，保留动作。'
  const after = '林冬：这张票，竟然是明晚的末班车。'
  const { calls, button, chat, feed, chapter, body } = await openScript(page, (route, turn) => {
    const result =
      turn <= 12
        ? reviewResult(turn, turn === 2 ? review : undefined)
        : {
            reply: '用车票上的日期制造悬念。',
            summary: '第 2 集修改建议',
            edits: [{ episode: 2, field: 'body', before: lines[1], after }],
          }
    return route.fulfill({ json: { value: JSON.stringify(result) } })
  })
  await button('请编剧审阅全剧').click()
  await expect(chat).toHaveValue(/逐集审阅全剧 12 集/)
  expect(calls).toHaveLength(0)
  const question = await chat.inputValue()
  await chat.press('Shift+Enter')
  await expect(chat).toHaveValue(question + '\n')
  await chat.press('Enter')
  await expect(page.getByLabel('起始集')).toHaveValue('1')
  await expect(page.getByLabel('结束集')).toHaveValue('12')
  expect(calls).toHaveLength(0)
  await button('确认发送').click()
  await expect(feed).toContainText('第 12 集审阅结果')
  await expect(feed).toContainText(review)
  await expect(button('预览修改')).toHaveCount(0)
  expectEpisodes(
    calls,
    lines.map((_, i) => i + 1),
  )

  await chat.fill(followUp)
  await button('发送给编剧').click()
  await expect(page.getByLabel('起始集')).toHaveValue('2')
  await expect(page.getByLabel('结束集')).toHaveValue('2')
  expect(calls).toHaveLength(12)
  await button('确认发送').click()
  await expect(button('预览修改')).toBeVisible()
  await page.screenshot({ path: info.outputPath('writer-reply.png') })
  expectEpisodes(calls.slice(12), [2])
  for (const text of [question, review, followUp]) expect(calls[12].prompt).toContain(text)
  await chapter.selectOption('1')
  await expect(body).toHaveValue(`△ 风起。\n${lines[1]}\n△ 灯灭。`)
  await chapter.selectOption('0')
  await button('预览修改').click()
  const preview = page.getByRole('dialog')
  await expect(preview).toContainText(lines[1])
  await expect(preview).toContainText(after)
  await page.screenshot({ path: info.outputPath('writer-preview.png') })
  await button('应用修改').click()
  await expect(chapter).toHaveValue('1')
  const revised = `△ 风起。\n${after}\n△ 灯灭。`
  await expect(body).toHaveValue(revised)
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await expect(feed).toContainText(review)
  await expect(feed).toContainText(followUp)
  await chapter.selectOption('0')
  await expect(body).toHaveValue(`△ 风起。\n${lines[0]}\n△ 灯灭。`)
  await chapter.selectOption('1')
  await expect(body).toHaveValue(revised)
  expect(calls).toHaveLength(13)
})

test('指定 9-12 集时自动选好范围，第 10 集超时后刷新可继续且不重复审阅第 9 集', async ({ page }) => {
  const order = [9, 10, 10, 11, 12]
  const { calls, button, chat, feed } = await openScript(page, (route, turn) => {
    if (turn === 2)
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '\n\n' + JSON.stringify({ error: 'The operation was aborted due to timeout' }),
      })
    return route.fulfill({ json: { value: JSON.stringify(reviewResult(order[turn - 1])) } })
  })
  await chat.fill('9-12集重新读一下并修改')
  await button('发送给编剧').click()
  await expect(page.getByLabel('起始集')).toHaveValue('9')
  await expect(page.getByLabel('结束集')).toHaveValue('12')
  await button('确认发送').click()
  await expect(button('从第 10 集继续')).toBeVisible()
  await expect(feed).toContainText('超时')
  await expect(feed).not.toContainText('The operation was aborted')
  await expect(feed).toContainText('第 9 集审阅结果')
  expectEpisodes(calls, [9, 10])
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await expect(feed).toContainText('第 9 集审阅结果')
  await button('从第 10 集继续').click()
  await expect(page.getByLabel('起始集')).toHaveValue('10')
  await expect(page.getByLabel('结束集')).toHaveValue('12')
  expect(calls).toHaveLength(2)
  await button('确认发送').click()
  for (const episode of [9, 10, 11, 12]) await expect(feed).toContainText(`第 ${episode} 集审阅结果`)
  await expect(button('从第 10 集继续')).toHaveCount(0)
  expectEpisodes(calls, order)
})

test('编剧请求失败后保留原文，不产生可应用的改稿', async ({ page }) => {
  const error = '编剧服务暂时不可用。'
  const { calls, button, chat, feed, body } = await openScript(page, (route) =>
    route.fulfill({ status: 503, json: { error } }),
  )
  const before = await body.inputValue()
  await page.getByLabel('对话范围').selectOption('current')
  await chat.fill('把第一集的开场改成夜景。')
  await button('发送给编剧').click()
  await button('确认发送').click()
  await expect(feed).toContainText(error)
  await expect(chat).toBeEnabled()
  await expect(body).toHaveValue(before)
  await expect(button('预览修改')).toHaveCount(0)
  expect(calls).toHaveLength(1)
})

test('只审指定区间，第二集未返回时不会并发后续集，停止后可从断点接着审', async ({ page }, info) => {
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const { calls, button, chat, feed } = await openScript(page, async (route, turn) => {
    if (turn === 2) await blocked
    await route
      .fulfill({
        json: {
          value: JSON.stringify(reviewResult([4, 5, 5, 6][turn - 1], turn === 2 ? '过时的回复' : undefined)),
        },
      })
      .catch(() => {})
  })
  await chat.fill('检查这几集的连贯性。')
  await chat.press('Enter')
  await page.getByLabel('起始集').selectOption('4')
  await page.getByLabel('结束集').selectOption('6')
  await expect(page.getByRole('dialog')).toContainText('3 次')
  await page.screenshot({ path: info.outputPath('review-range.png') })
  await button('确认发送').click()
  await expect(feed).toContainText('正在审阅第 5 集')
  await expect(feed).toContainText('本次上限 60 分钟')
  await expect.poll(() => calls.length).toBe(2)
  expect(calls[1].prompt).toContain('第 4 集要点')
  await button('停止').click()
  await expect(button('从第 5 集继续')).toBeVisible()
  release()
  expectEpisodes(calls, [4, 5])
  await button('从第 5 集继续').click()
  await button('确认发送').click()
  await expect(feed).toContainText('第 6 集审阅结果')
  await expect(feed).not.toContainText('过时的回复')
  expectEpisodes(calls, [4, 5, 5, 6])
})

test('窄屏切换到单集，停止对话后仍可重试，手动修改会阻止覆盖', async ({ page }) => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const question = '仅把本集车票改成船票'
  const { calls, button, chat, feed, body } = await openScript(page, async (route, turn) => {
    if (turn === 1) await pending
    await route
      .fulfill({
        json: {
          value: JSON.stringify({
            reply: '可以改为船票。',
            edits: [{ episode: 1, field: 'body', before: lines[0], after: '林冬：这是船票。' }],
          }),
        },
      })
      .catch(() => {})
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('对话范围').selectOption('current')
  await chat.fill(question)
  await chat.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(button('确认发送')).toHaveCount(0)
  await chat.press('Enter')
  await button('确认发送').click()
  await expect.poll(() => calls.length).toBe(1)
  expect(calls[0].prompt).not.toContain(lines[1])
  await button('停止').click()
  await expect(feed).toContainText('已停止对话')
  finish()
  await expect(chat).toHaveValue(question)
  await chat.press('Enter')
  await expect(button('预览修改')).toBeVisible()
  await body.fill('我决定保留车票。')
  await button('预览修改').click()
  await expect(button('应用修改')).toBeDisabled()
  await expect(page.getByRole('dialog')).toContainText('原稿已变动')
  await button('忽略全部待选').click()
  await expect(body).toHaveValue('我决定保留车票。')
  await expect(feed).toContainText('已忽略')
})
