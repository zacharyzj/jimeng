import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { makeProject, presets } from '../src/project.ts'
import { testVideo } from './videoFixture.ts'

test('中文可选字幕持久化，单镜、连播、SRT 和实际导出共用一个时间窗', async ({ page }) => {
  test.setTimeout(90000)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.route('**/api/**', (route) => {
    const info = route.request().url().endsWith('/api/status') ? { providers: {}, keys: {}, models: {} } : {}
    return route.fulfill({ json: { value: info } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  const p = makeProject({
    title: '海岸',
    ratio: '9:16',
    style: presets[0],
    references: [],
    audience: '',
    prompt: '',
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [
      {
        title: '第一集',
        body: '夜色',
        outline: '',
        shotSource: '夜色',
        shots: ['林晚（低声）：是你吗？', '无对白'].map((dialogue, i) => ({
          id: String(i),
          scene: '渡口',
          camera: '特写',
          description: '林晚走向渡口',
          characters: ['林晚'],
          dialogue,
          seconds: 3,
        })),
      },
    ],
  })
  await page.evaluate(
    async ({ p, url }) => {
      const video = await (await fetch(url)).blob()
      for (const shot of p.episodes[0].shots) shot.video = video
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
    { p, url: testVideo().video },
  )
  await page.reload()
  await click('剪辑')
  const overlay = page.locator('.shot-subtitles')
  const enabled = page.getByLabel('本集显示并导出字幕')
  const text = page.getByLabel('本镜字幕', { exact: true })
  const video = page.locator('.pr-player video')
  await expect(overlay).toHaveCount(0)
  await click('配音与配乐')
  await expect(enabled).not.toBeChecked()
  await enabled.check()
  await expect(text).toHaveValue('是你吗？')
  await text.fill('船还没开。')
  await page.getByLabel('字幕开始时间').fill('0.6')
  await page.getByLabel('字幕结束时间').fill('4')
  await expect(page.getByText(/请设置有效的起止时间/)).toBeVisible()
  await page.getByLabel('字幕结束时间').fill('2.2')
  const srt = page.waitForEvent('download')
  await click('下载本集 SRT')
  const file = await readFile(await (await srt).path(), 'utf8')
  expect(file.trim()).toBe('1\r\n00:00:00,600 --> 00:00:02,200\r\n船还没开。')
  await page.keyboard.press('Escape')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('剪辑')
  await expect(video).toHaveJSProperty('videoWidth', 96)
  await expect(overlay).toHaveAttribute('aria-label', '')
  await video.evaluate((v: HTMLVideoElement) => {
    v.currentTime = 1
  })
  await expect(overlay).toHaveAttribute('aria-label', '船还没开。')
  await click('从头连播')
  await expect(page.locator('.pr-strip button').nth(1)).toHaveAttribute('aria-pressed', 'true', {
    timeout: 9000,
  })
  await expect(overlay).toHaveAttribute('aria-label', '')
  await page.locator('.pr-strip button').first().click()
  for (const name of ['导出本镜', '导出本集']) {
    const download = page.waitForEvent('download')
    await click(name)
    const encoded = await readFile(await (await download).path())
    // The horizontal test clip leaves the lower third of a portrait export black.
    // Decode the recorded file and count actual white text pixels at a timed sample.
    const samples = await page.evaluate(async (bytes) => {
      const v = document.createElement('video')
      v.muted = true
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]))
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      canvas.width = 360
      canvas.height = 640
      try {
        v.src = url
        await v.play()
        const white: number[] = []
        for (const time of [0.2, 1.2, 2.55]) {
          while (!v.ended && v.currentTime < time) await new Promise((resolve) => setTimeout(resolve, 25))
          ctx.drawImage(v, 0, 0, 360, 640)
          const pixels = ctx.getImageData(0, 500, 360, 70).data
          let count = 0
          for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 180) count++
          white.push(count)
        }
        return white
      } finally {
        v.pause()
        URL.revokeObjectURL(url)
      }
    }, encoded.toString('base64'))
    expect(samples[0]).toBe(0)
    expect(samples[1]).toBeGreaterThan(50)
    expect(samples[2]).toBe(0)
  }
  await click('配音与配乐')
  await click('恢复自动字幕')
  await expect(text).toHaveValue('是你吗？')
  await enabled.uncheck()
  await page.keyboard.press('Escape')
  await expect(overlay).toHaveCount(0)
})
