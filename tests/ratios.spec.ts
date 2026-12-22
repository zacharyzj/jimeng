import { expect, test } from '@playwright/test'

for (const [width, height] of [
  [1440, 900],
  [1280, 600],
  [390, 844],
]) {
  test(`画面比例在 ${width}×${height} 下完整可点，切换竖屏保留风格`, async ({ page }, info) => {
    await page.setViewportSize({ width, height })
    await page.goto('/')
    await page.locator('.style-card').filter({ hasText: '东方奇幻' }).click()
    const trigger = page.getByTitle('画面比例', { exact: true })
    const grid = page.locator('.ratios')
    const options = grid.getByRole('button')
    await trigger.click()
    await expect(grid).toBeInViewport({ ratio: 1 })
    await expect(options).toHaveCount(6)
    // A button behind a style card still has a visible bounding box.
    const covered = await options.evaluateAll((buttons) =>
      buttons
        .filter((button) => {
          const { x, y, width, height } = button.getBoundingClientRect()
          return !button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
        })
        .map((button) => button.textContent),
    )
    expect(covered).toEqual([])
    if (width === 1440) await page.screenshot({ path: info.outputPath('ratios.png') })
    for (const ratio of ['3:4', '9:16']) {
      await options.filter({ hasText: ratio }).click()
      await expect(grid).toBeHidden()
      await expect(trigger).toContainText(ratio)
      await expect(page.locator('.style-card.selected')).toHaveText('东方奇幻')
      await trigger.click()
    }
    await page.keyboard.press('Escape')
    await expect(grid).toBeHidden()
    await trigger.click()
    await page.mouse.click(4, 4)
    await expect(grid).toBeHidden()
  })
}
