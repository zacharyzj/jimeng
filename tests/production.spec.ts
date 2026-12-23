import { stat } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

test('导入剧本后按确认步骤制作资产、编辑分镜、生成离线预演并导出单集', async ({ page }) => {
  test.setTimeout(90_000)
  const modelCalls: string[] = []
  await page.route(/\/api\/(text|image|video)$/, (route) => {
    modelCalls.push(route.request().url())
    return route.abort()
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.goto('/')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('视频生成', { exact: true }).selectOption('demo')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill(
      [
        '第 1 集 海风',
        '场1-1 夜 外 渡轮码头',
        '出场人物：林晚（黄色雨衣）',
        '△ 林晚回头望向渡轮。',
        '林晚：船还没开！',
      ].join('\n'),
    )
  await click('进入画布')
  await click('分析剧本')
  await expect(page.getByRole('dialog', { name: '选择角色形象形式' })).toBeVisible()
  await click('确认形式')
  await expect(page.getByText('已配图 0 / 2', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: /^补齐形象与场景图/ }).click()
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(2)
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await expect(page.getByText(/角色\s*1\s*场景\s*1\s*镜头\s*2/)).toBeVisible()
  await click('编辑分镜')
  await click('编辑镜头')
  await page.getByLabel('画面与动作').fill('林晚回头，望向正在靠岸的渡轮。')
  await click('保存镜头')
  await expect(page.getByText('林晚回头，望向正在靠岸的渡轮。')).toBeVisible()
  await click('生成预演')
  await expect(page.getByRole('dialog', { name: '确认离线预演' })).toBeVisible()
  await expect(page.locator('video')).toHaveCount(0)
  await click('确认预演')
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 540, { timeout: 30_000 })
  await click('生成本集预演')
  await click('确认预演')
  await page.getByRole('button', { name: '进入剪辑' }).click({ timeout: 30_000 })
  await click('后移')
  await expect(page.getByRole('button', { name: '后移' })).toBeDisabled()
  await click('从头连播')
  await expect(page.locator('video')).toHaveJSProperty('paused', false)
  await click('停止连播')
  const download = page.waitForEvent('download', { timeout: 30_000 })
  await click('导出本集')
  const result = await download
  expect(result.suggestedFilename()).toMatch(/第1集\.(webm|mp4)$/)
  expect((await stat(await result.path())).size).toBeGreaterThan(10_000)
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('助手分工')
  await expect(page.getByLabel('视频生成', { exact: true })).toHaveValue('demo')
  await click('完成')
  await click('剪辑')
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 540)
  await click('分镜')
  await click('编辑分镜')
  await expect(page.getByTitle('下载此镜头')).toHaveAttribute('download', /webm$/)
  await click('剧本')
  const body = page.getByLabel('在这里写下场景', { exact: false })
  await body.fill((await body.inputValue()) + '\n△ 风停了。')
  await click('分镜')
  await expect(page.getByText('本集正文已经修改，请先核对分镜。')).toBeVisible()
  expect(modelCalls).toEqual([])
})
