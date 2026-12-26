import { test, expect } from '@playwright/test'
import { makeProject, presets } from '../src/project.ts'
import { testVideo } from './videoFixture.ts'

test('大工程切页与连续切镜仅渲染可见内容，缩略列表和助手历史仍可访问', async ({ page }) => {
  test.setTimeout(90000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/api/**', (route) =>
    route.request().url().endsWith('/api/status')
      ? route.fulfill({ json: { value: { providers: {}, keys: {}, models: {} } } })
      : route.abort(),
  )
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  const p = makeProject({
    title: '长篇剪辑测试',
    audience: '',
    prompt: '',
    ratio: '16:9',
    style: presets[0],
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [{ title: '渡口', body: '渡口日出', outline: '', shots: [] }],
  })
  const { frame, video } = testVideo()
  await page.evaluate(
    async ({ p, frame, video }) => {
      const bytes = Uint8Array.from(atob(video.split(',')[1]), (s) => s.charCodeAt(0))
      p.episodes = Array.from({ length: 60 }, (_, ep) => ({
        title: '渡口 ' + (ep + 1),
        body: '渡口日出',
        outline: '',
        shotSource: '渡口日出',
        shots: Array.from({ length: ep ? 60 : 480 }, (_, i) => ({
          id: ep + '-' + i,
          scene: '码头' + (i % 120),
          description: '远处传来汽笛声 ' + i,
          characters: [],
          camera: '全景',
          dialogue: '',
          seconds: 3,
          firstFrame: frame,
          video: new Blob([bytes], { type: 'video/webm' }),
          videoSource: 'demo' as const,
        })),
      }))
      p.assets = Array.from({ length: 240 }, (_, i) => ({
        id: 'asset-' + i,
        name: '码头' + i,
        kind: 'scene' as const,
        variant: '',
        description: '清晨',
        image: frame,
        episodes: [],
      }))
      p.messages = Array.from({ length: 500 }, (_, i) => ({
        role: 'assistant' as const,
        text: '完成记录 ' + i,
      }))
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open('muxu-studio')
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('projects', 'readwrite')
        tx.objectStore('projects').put({ ...p, videoDefaultsVersion: 2 })
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
      db.close()
      sessionStorage.setItem('lastProject', p.id)
    },
    { p, frame, video },
  )
  await page.reload()
  await page.locator('.canvas .script-page').waitFor()
  const metrics = await page.evaluate(async () => {
    const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const times: Record<string, number[]> = {}
    const nodes: Record<string, number> = {}
    async function click(button: HTMLElement, label: string, video = false) {
      await nextFrame()
      const start = performance.now()
      button.click()
      await nextFrame()
      await nextFrame()
      if (video) {
        for (
          let i = 0;
          i < 180 && (document.querySelector<HTMLVideoElement>('.pr-player video')?.readyState ?? 0) < 2;
          i++
        )
          await nextFrame()
        if ((document.querySelector<HTMLVideoElement>('.pr-player video')?.readyState ?? 0) < 2)
          throw Error('预览未就绪')
      }
      ;(times[label] ??= []).push(Math.round(performance.now() - start))
      nodes[label] = document.querySelectorAll('.canvas *').length
    }
    const tab = (name: string) =>
      click(
        document.querySelector<HTMLElement>('.canvas .tools [aria-label="' + name + '"]')!,
        name,
        name === '剪辑',
      )
    for (let i = 0; i < 4; i++) {
      await tab('制作资产库')
      await tab('分镜')
      await tab('剪辑')
      for (let n = 0; n < 4; n++) {
        const buttons = document.querySelectorAll<HTMLElement>('.pr-strip button')
        await click(buttons[n % 2 === 0 ? 1 : 0], '切镜', true)
      }
      if (i !== 3) await tab('剧本')
    }
    return { times, nodes }
  })
  console.log('大工程切页与预览（毫秒）', JSON.stringify(metrics))
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96)
  await expect(page.locator('.pr-strip [aria-pressed=true]')).toHaveAttribute('title', '远处传来汽笛声 0')
  expect(await page.locator('.pr-strip button').count()).toBeLessThan(25)
  await expect(page.locator('.feed .bubble').last()).toHaveText('完成记录 499')
  expect(await page.locator('.feed .bubble').count()).toBeLessThan(100)
  await page.getByRole('button', { name: '查看更早的记录' }).click()
  await expect(page.locator('.feed .bubble').first()).toHaveText('完成记录 380')
  // A continuous preview owns two video blobs at most. Standby stays detached;
  // promotion must reuse the prepared decoder, not just load the same URL again.
  await page.evaluate(() => {
    const create = document.createElement.bind(document)
    const clips: HTMLVideoElement[] = []
    Object.assign(window, { clips })
    document.createElement = ((name: string, options?: ElementCreationOptions) => {
      const el = create(name, options)
      if (el instanceof HTMLVideoElement) clips.push(el)
      return el
    }) as typeof document.createElement
  })
  const clips = () =>
    page.evaluate(() =>
      (window as unknown as { clips: HTMLVideoElement[] }).clips
        .filter((el) => el.hasAttribute('src'))
        .map((el) => el.isConnected),
    )
  await page.getByRole('button', { name: '从头连播' }).click()
  await expect.poll(clips).toEqual([false])
  await page.locator('.pr-player video').evaluate((v: HTMLVideoElement) => {
    v.currentTime = v.duration
  })
  await expect(page.locator('.pr-strip [aria-pressed=true]')).toHaveAttribute('title', '远处传来汽笛声 1')
  await expect.poll(clips).toEqual([true, false])
  await page.getByRole('button', { name: '停止连播' }).click()
  await expect.poll(clips).toEqual([true])
  await page.getByRole('button', { name: '制作资产库', exact: true }).click()
  await expect.poll(clips).toEqual([])
  await expect(page.getByTitle('查看大图').first()).toBeVisible()
  expect(await page.getByTitle('查看大图').count()).toBeLessThan(60)
  await page.locator('.work-area').evaluate((area) => {
    area.scrollTop = area.scrollHeight
  })
  await expect(page.locator('.pr-grid article').last().locator('strong')).toHaveText('码头239')
  await expect(page.locator('.pr-grid article').first().locator('img')).toHaveCount(0)
  await page.getByPlaceholder('搜索资产').fill('码头239')
  await expect(page.locator('.pr-grid .pr-card strong').first()).toHaveText('码头239')
  expect(errors).toEqual([])
})
