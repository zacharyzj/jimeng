import { expect, test } from '@playwright/test'
import { makeProject, presets } from '../src/project.ts'
import { testVideo } from './videoFixture.ts'

test('资产库按可见范围预览，离屏释放缩略图，弹窗仍可播放和下载原片', async ({ page }) => {
  await page.route('**/api/status', (route) =>
    route.fulfill({ json: { value: { providers: {}, keys: {}, models: {} } } }),
  )
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  const { frames, video } = testVideo()
  const project = makeProject({
    title: '原项目',
    audience: '',
    prompt: '',
    ratio: '16:9',
    style: presets[0],
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: [
      {
        title: '归来',
        body: '推门而入。',
        outline: '',
        shots: Array.from({ length: 80 }, (_, i) => ({
          id: 'shot-' + i,
          scene: '楼道',
          characters: [],
          description: '推开门。',
          camera: '近景',
          dialogue: '',
          seconds: 3,
          firstFrame: i === 0 ? frames[0] : i === 2 ? 'data:image/png;base64,YQ==' : undefined,
        })),
      },
    ],
  })
  await page.evaluate(
    async ({ project, video, cover }) => {
      const blob = await (await fetch(video)).blob()
      const episode = project.episodes[0]
      for (const shot of episode.shots) shot.video = blob
      // Project copies retain the original shot IDs.
      const copy = {
        ...project,
        id: 'copy',
        title: '副本',
        updated: project.updated - 1,
        episodes: [{ ...episode, shots: [{ ...episode.shots[0], firstFrame: undefined, keyFrame: cover }] }],
      }
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('muxu-studio')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('projects', 'readwrite')
        for (const p of [project, copy]) tx.objectStore('projects').put({ ...p, videoDefaultsVersion: 2 })
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
      db.close()
    },
    { project, video, cover: frames[1] },
  )
  await page.reload()
  await page.getByRole('button', { name: '资产与主题', exact: true }).click()
  const cards = page.locator('.lib-card')
  await expect(cards).toHaveCount(81)
  await expect(cards.first().locator('img')).toHaveAttribute('src', frames[0])
  await expect(cards.first().locator('video')).toHaveCount(0)
  await expect(cards.nth(2).locator('video')).toHaveAttribute('src', /^blob:/)
  await expect(cards.last().locator('img,video')).toHaveCount(0)
  const thumbnail = cards.nth(1).locator('video')
  await expect(thumbnail).toHaveAttribute('src', /^blob:/)
  const oldUrl = await thumbnail.getAttribute('src')
  await cards.nth(1).click()
  const modal = page.getByRole('dialog')
  await expect(modal.locator('video')).toHaveJSProperty('videoWidth', 96)
  await page.locator('main.lib').evaluate((node) => {
    node.scrollTop = node.scrollHeight
  })
  await expect(cards.last().locator('img')).toHaveAttribute('src', frames[1])
  await expect(thumbnail).toHaveCount(0)
  expect(
    await page.evaluate(
      (url) =>
        fetch(url!).then(
          () => true,
          () => false,
        ),
      oldUrl,
    ),
  ).toBe(false)
  const download = page.waitForEvent('download')
  await modal.getByRole('button', { name: '下载文件' }).click()
  expect((await download).suggestedFilename()).toMatch(/\.webm$/)
  await modal.getByRole('button', { name: '关闭' }).click()
  await page.getByLabel('选择项目').selectOption('copy')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('副本')
  await expect(cards.first().locator('img')).toHaveAttribute('src', frames[1])
  await cards.first().click()
  await expect(modal.locator('video')).toHaveJSProperty('videoWidth', 96)
})
