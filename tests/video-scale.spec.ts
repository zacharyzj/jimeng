import { expect, test } from '@playwright/test'
import { ArrayBufferTarget, Muxer } from 'webm-muxer'
import { makeProject, presets } from '../src/project.ts'

test('长列表的旧预演逐镜识别，最后一镜可直接定位，窄窗口能看到确认按钮', async ({ page }) => {
  const calls: string[] = []
  await page.route('**/api/**', (route) => {
    if (new URL(route.request().url()).pathname !== '/api/status') {
      calls.push(route.request().url())
      return route.abort()
    }
    return route.fulfill({
      json: {
        value: {
          providers: {},
          keys: {},
          models: {},
          media: { comfyui: { ready: true, images: { 'flux-2-klein-4b': { ready: true } } } },
        },
      },
    })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  const target = new ArrayBufferTarget()
  const muxer = new Muxer({ target, video: { codec: 'V_VP8', width: 540, height: 960, frameRate: 12 } })
  muxer.addVideoChunkRaw(new Uint8Array(128), 'key', 0)
  muxer.finalize()
  const body = '宫灯亮起。'
  const p = makeProject({
    title: '灯影',
    audience: '',
    prompt: '',
    ratio: '9:16',
    style: presets[1],
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [
      {
        title: '夜归',
        body,
        outline: '',
        shotSource: body,
        shots: Array.from({ length: 106 }, (_, i) => ({
          id: 'shot-' + i,
          scene: '朱红长廊',
          characters: [],
          description: '风吹动宫灯，灯影摇曳。',
          camera: '近景',
          dialogue: '',
          seconds: i < 25 ? 5 : 4,
        })),
      },
    ],
  })
  p.mediaAgents!.video = { provider: 'demo' }
  await page.evaluate(
    async ({ p, data }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      for (const shot of p.episodes[0].shots) shot.video = new Blob([bytes], { type: 'video/webm' })
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('muxu-studio')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('projects', 'readwrite')
        tx.objectStore('projects').put(p)
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
      db.close()
      sessionStorage.setItem('lastProject', p.id)
    },
    { p, data: Buffer.from(target.buffer).toString('base64') },
  )
  await page.reload()
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('分镜')
  await expect(page.locator('.pr-episode')).toContainText('正式视频 0 · 离线预演 106 · 待生成 0')
  await click('批量生成视频')
  const dialog = page.getByRole('dialog', { name: '确认生成视频' })
  await expect(dialog).toContainText('本次 106 个镜头 · 449 秒')
  await expect(dialog).toContainText('将替换 106 个离线预演')
  await dialog.screenshot({ path: test.info().outputPath('episode.png') })
  await dialog.getByRole('button', { name: '关闭' }).click()
  await click('编辑分镜')
  const strip = page.getByRole('toolbar', { name: '镜头列表' })
  const thumb = (i: number) => strip.locator('[data-shot-index="' + i + '"]')
  await strip.scrollIntoViewIfNeeded()
  await expect(thumb(0)).toHaveAttribute('aria-pressed', 'true')
  await expect(thumb(105)).toHaveCount(0)
  await expect(strip.locator('video')).toHaveCount(0)
  await strip.evaluate((el) => {
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2
  })
  await expect(thumb(53)).toBeInViewport()
  expect(await strip.getByRole('button').count()).toBeLessThan(18)
  await thumb(53).click()
  await thumb(53).press('ArrowLeft')
  await expect(thumb(52)).toBeFocused()
  await thumb(52).press('Home')
  await expect(thumb(0)).toBeFocused()
  await thumb(0).press('End')
  await expect(thumb(105)).toBeFocused()
  await expect(thumb(105)).toHaveAttribute('aria-pressed', 'true')
  await expect(thumb(105)).toBeInViewport({ ratio: 0.95 })
  await page.setViewportSize({ width: 390, height: 740 })
  await strip.scrollIntoViewIfNeeded()
  await expect(thumb(105)).toBeInViewport({ ratio: 0.95 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await click('替换为 AI 视频')
  const last = dialog.getByLabel('镜头 106', { exact: true })
  await expect(last).toBeChecked()
  await expect(last).toBeInViewport()
  await expect(dialog).toContainText('本次 1 个镜头 · 4 秒')
  await page.setViewportSize({ width: 390, height: 740 })
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBeTruthy()
  const confirm = dialog.getByRole('button', { name: '确认生成' })
  await confirm.scrollIntoViewIfNeeded()
  await expect(confirm).toBeInViewport()
  expect(calls).toEqual([])
})
