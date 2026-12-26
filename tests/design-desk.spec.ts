import { test, expect, type Page, type Route } from '@playwright/test'
import { makeProject, presets } from '../src/project.ts'
import { testVideo } from './videoFixture.ts'

async function studio(page: Page, confirm = true) {
  const status = {
    providers: {
      codex: { ready: true, cli: true },
      gemini: { ready: true, api: true },
      deepseek: { ready: false },
    },
    keys: {},
    models: {},
  }
  const images: Route[] = []
  const scripts: Route[] = []
  const audits: Route[] = []
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  if (confirm) page.on('dialog', (dialog) => dialog.accept())
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: status } })
    if (path === '/api/image') images.push(route)
    else if (path === '/api/text') {
      const data = route.request().postDataJSON()
      if (data.directorReview) audits.push(route)
      else scripts.push(route)
    } else return route.abort()
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await button('本地工作区').waitFor()
  const { frames } = testVideo()
  const p = makeProject({
    title: '并行制作',
    prompt: '',
    audience: '',
    ratio: '16:9',
    style: { ...presets[0], image: frames[0] },
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'codex' },
    episodes: ['登船', '离岸', '归航'].map((title) => ({
      title,
      body: title + '，林晚向海面挥手',
      outline: '',
      shots: [],
    })),
  })
  p.storyFrames = false
  p.mediaAgents = { image: { provider: 'gemini' }, video: { provider: 'demo' } }
  p.assets = ['林晚', '林晚', '周明', '苏宁'].map((name, i) => ({
    id: 'a' + i,
    kind: 'character',
    name,
    variant: ['红裙', '雨衣', '制服', '白衣'][i],
    description: '人物' + i,
    episodes: [],
  }))
  await page.evaluate(async (p) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('muxu-studio')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('projects', 'readwrite')
      tx.objectStore('projects').put({ ...p, videoDefaultsVersion: 2 })
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
    db.close()
    sessionStorage.setItem('lastProject', p.id)
  }, p)
  await page.reload()
  await button('多窗口制作').waitFor()
  const desk = page.getByRole('region', { name: '多窗口工作台' })
  const episode = async (i: number) => {
    await desk.getByLabel('选择分集').selectOption(String(i))
    await button('打开分集').click()
    return desk.getByRole('region', { name: '第 ' + (i + 1) + ' 集 · ' + p.episodes[i].title })
  }
  const asset = async (i: number) => {
    await desk.getByLabel('选择资产').selectOption('a' + i)
    await button('打开资产').click()
    return desk.getByRole('region', { name: '角色 · ' + p.assets[i].name + ' · ' + p.assets[i].variant })
  }
  const finish = (route: Route, value: unknown) => route.fulfill({ json: { value } })
  const split = (route: Route, description: string) =>
    finish(
      route,
      JSON.stringify({
        shots: [
          { scene: '码头', camera: '全景', description, dialogue: '', seconds: 4, characters: ['林晚'] },
        ],
      }),
    )
  const audit = (route: Route) => finish(route, JSON.stringify({ reviews: [] }))
  const image = (route: Route, i: number) => finish(route, frames[i])
  return { desk, button, asset, episode, scripts, images, audits, split, audit, image, errors, frames }
}

test('收起的草稿仍保护项目，取消关闭后可继续保存，清空后正常关闭', async ({ page }) => {
  const { button, asset } = await studio(page, false)
  await button('多窗口制作').click()
  const lin = await asset(0)
  await lin.getByLabel('资产描述').fill('大红斗篷')
  await button('收起窗口').click()
  await expect(page.locator('html')).toHaveAttribute('data-busy', 'true')
  let warning = ''
  page.once('dialog', (dialog) => {
    warning = dialog.message()
    return dialog.dismiss()
  })
  await button('关闭 并行制作').click()
  expect(warning).toContain('草稿')
  await button('多窗口制作').click()
  await expect(lin.getByLabel('资产描述')).toHaveValue('大红斗篷')
  await lin.getByRole('button', { name: '保存描述' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-busy', 'false')
  await button('关闭 并行制作').click()
  await expect(button('多窗口制作')).toHaveCount(0)
})

test('上传图片完成时合并最新资产，保留其间工作台中的修改', async ({ page }) => {
  const { button, asset, frames } = await studio(page)
  await button('制作资产库').click()
  await page.evaluate(() => {
    const decode = Image.prototype.decode
    Image.prototype.decode = async function () {
      Image.prototype.decode = decode
      await decode.call(this)
      document.documentElement.dataset.waiting = 'true'
      await new Promise<void>((resolve) =>
        document.addEventListener('finish-upload', () => resolve(), { once: true }),
      )
    }
  })
  await page.getByLabel('上传林晚 · 红裙图片').setInputFiles({
    name: 'test.png',
    mimeType: 'image/png',
    buffer: Buffer.from(frames[1].split(',')[1], 'base64'),
  })
  await expect(page.locator('html')).toHaveAttribute('data-waiting', 'true')
  await button('多窗口制作').click()
  const zhou = await asset(2)
  await zhou.getByLabel('资产描述').fill('绣金制服')
  await zhou.getByRole('button', { name: '保存描述' }).click()
  await page.evaluate(() => document.dispatchEvent(new Event('finish-upload')))
  await expect((await asset(0)).getByRole('img')).toHaveAttribute('src', frames[1])
  await expect(zhou.getByLabel('资产描述')).toHaveValue('绣金制服')
})

test('工作台保留独立草稿，两集分镜与两个角色同时制作，乱序完成后保存正确', async ({ page }, info) => {
  const { desk, button, asset, episode, scripts, images, audits, split, audit, image, errors, frames } =
    await studio(page)
  await button('分镜').click()
  await button('打开分镜窗口').first().click()
  const one = await episode(0)
  await expect(desk.locator('.desk-window')).toHaveCount(1)
  await one.getByLabel('制作要求').fill('第一集逆光')
  const two = await episode(1)
  await two.getByLabel('制作要求').fill('第二集蓝调')
  await one.getByRole('button', { name: '收起窗口' }).click()
  await button('返回画布').click()
  await button('制作资产库').click()
  await button('打开形象设计窗口').first().click()
  const lin = await asset(0)
  await lin.getByLabel('资产描述').fill('绣花红裙')
  await lin.getByRole('button', { name: '保存描述' }).click()
  await desk.getByRole('navigation').getByRole('button', { name: /登船/ }).click()
  await expect(one.getByLabel('制作要求')).toHaveValue('第一集逆光')
  await expect(two.getByLabel('制作要求')).toHaveValue('第二集蓝调')
  await page.screenshot({ path: info.outputPath('workspace.png') })
  await one.getByRole('button', { name: '拆分镜' }).click()
  await expect.poll(() => scripts.length).toBe(1)
  await two.getByRole('button', { name: '拆分镜' }).click()
  await expect.poll(() => scripts.length).toBe(2)
  expect(scripts[0].request().postDataJSON().prompt).toContain('第一集逆光')
  expect(scripts[1].request().postDataJSON().prompt).toContain('第二集蓝调')
  await lin.getByRole('button', { name: '制作这张资产' }).click()
  await expect.poll(() => images.length).toBe(1)
  expect(images[0].request().postDataJSON().prompt).toContain('绣花红裙')
  const coat = await asset(1)
  await expect(coat.getByRole('button', { name: '制作这张资产' })).toBeDisabled()
  const zhou = await asset(2)
  await zhou.getByRole('button', { name: '制作这张资产' }).click()
  await expect.poll(() => images.length).toBe(2)
  const su = await asset(3)
  await su.getByRole('button', { name: '制作这张资产' }).click()
  await expect(su.getByRole('status')).toContainText('排队中')
  const third = await episode(2)
  await third.getByRole('button', { name: '拆分镜' }).click()
  await expect(third.getByRole('status')).toContainText('排队中')
  await button('任务中心').click()
  const center = page.getByRole('dialog', { name: '任务中心' })
  await expect(center.getByRole('article')).toHaveCount(6)
  await center
    .getByRole('article')
    .filter({ hasText: '等待文字模型' })
    .getByRole('button', { name: '停止' })
    .click()
  await center
    .getByRole('article')
    .filter({ hasText: '等待云端生图' })
    .getByRole('button', { name: '定位' })
    .click()
  await expect(su).toHaveClass(/active/)
  await su.getByRole('button', { name: '停止' }).click()
  await expect(su.getByRole('button', { name: '制作这张资产' })).toBeEnabled()
  await split(scripts[1], '第二集举手')
  await expect.poll(() => audits.length).toBe(1)
  await split(scripts[0], '第一集登船')
  await expect.poll(() => audits.length).toBe(2)
  await Promise.all([image(images[1], 1), audit(audits[1]), image(images[0], 0), audit(audits[0])])
  await expect(desk.getByRole('status')).toHaveCount(0)
  await expect(one.getByLabel('画面描述')).toHaveValue('第一集登船')
  await expect(two.getByLabel('画面描述')).toHaveValue('第二集举手')
  await expect(lin.getByRole('img')).toHaveAttribute('src', frames[0])
  await expect(zhou.getByRole('img')).toHaveAttribute('src', frames[1])
  await one.getByLabel('对白').fill('慢点走。')
  await one.getByRole('button', { name: '保存镜头' }).click()
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await button('多窗口制作').click()
  await expect((await episode(0)).getByLabel('对白')).toHaveValue('慢点走。')
  await expect((await episode(1)).getByLabel('画面描述')).toHaveValue('第二集举手')
  await expect((await asset(0)).getByLabel('资产描述')).toHaveValue('绣花红裙')
  await expect((await asset(2)).getByRole('img')).toHaveJSProperty('naturalWidth', 96)
  expect(images).toHaveLength(2)
  expect(scripts).toHaveLength(2)
  expect(errors).toEqual([])
})

test('批量分镜按两个文字席位调度，导演审查结束后再启动下一集', async ({ page }) => {
  const { button, scripts, audits, split, audit, errors } = await studio(page)
  await button('分镜').click()
  await button('补齐全部分镜').click()
  await page.getByRole('checkbox', { name: /分集并行/ }).check()
  await button('确认生成').click()
  const center = page.getByRole('dialog', { name: '任务中心' })
  await expect(center).toContainText('等待文字模型')
  await expect.poll(() => scripts.length).toBe(2)
  await split(scripts[1], '第二集')
  await expect.poll(() => audits.length).toBe(1)
  expect(scripts).toHaveLength(2)
  await audit(audits[0])
  await expect.poll(() => scripts.length).toBe(3)
  await Promise.all([split(scripts[2], '第三集'), split(scripts[0], '第一集')])
  await expect.poll(() => audits.length).toBe(3)
  await Promise.all(audits.slice(1).map(audit))
  await expect(center.getByRole('article').filter({ hasText: '已完成' })).toHaveCount(3)
  await button('收起任务中心').click()
  await expect(button('编辑分镜')).toHaveCount(3)
  expect(errors).toEqual([])
})

test('分镜审查后立即释放文字位置，等待中的分集和本集配图接续制作', async ({ page }) => {
  const { button, scripts, images, audits, split, audit, image, errors } = await studio(page)
  await button('分镜').click()
  await button('补齐全部分镜').click()
  const modal = page.getByRole('dialog', { name: '确认制作' })
  await modal.getByRole('checkbox', { name: /分集并行/ }).check()
  await modal.getByRole('checkbox', { name: /同步生成/ }).check()
  await button('确认生成').click()
  await expect.poll(() => scripts.length).toBe(2)
  await split(scripts[0], '起航')
  await expect.poll(() => audits.length).toBe(1)
  await audit(audits[0])
  // The first image request is still pending when the third script starts.
  await expect.poll(() => [scripts.length, images.length]).toEqual([3, 1])
  await Promise.all([split(scripts[1], '日落'), split(scripts[2], '夜航')])
  await expect.poll(() => audits.length).toBe(3)
  await Promise.all(audits.slice(1).map(audit))
  const center = page.getByRole('dialog', { name: '任务中心' })
  await expect(center).toContainText('等待云端生图')
  expect(images).toHaveLength(2)
  for (let i = 0; i < 6; i++) {
    await expect.poll(() => images.length).toBeGreaterThan(i)
    const req = images[i].request().postDataJSON()
    expect(req.prompt).toContain(i < 3 ? '首帧' : '关键帧')
    await image(images[i], i % 2)
  }
  await expect(center.getByRole('article').filter({ hasText: '已完成' })).toHaveCount(3)
  await button('收起任务中心').click()
  await expect(page.locator('.pr-episode').filter({ hasText: '首帧 1 / 1 · 关键帧 1 / 1' })).toHaveCount(3)
  expect(images).toHaveLength(6)
  expect(errors).toEqual([])
})

test('并行生图保持同一角色的参考顺序，同时处理其他两位角色', async ({ page }) => {
  const { button, images, image, errors, frames } = await studio(page)
  await button('制作资产库').click()
  await page.locator('.pr').getByRole('button', { name: '批量生图' }).click()
  await page.getByRole('checkbox', { name: /并行生图/ }).check()
  await button('确认生成').click()
  const center = page.getByRole('dialog', { name: '任务中心' })
  await expect(center).toContainText('等待云端生图')
  await expect.poll(() => images.length).toBe(2)
  const first = images.find((r) => r.request().postDataJSON().prompt.includes('红裙'))!
  await image(first, 0)
  await expect.poll(() => images.length).toBe(3)
  expect(images[2].request().postDataJSON().prompt).toContain('苏宁')
  await image(images[2], 1)
  await expect.poll(() => images.length).toBe(4)
  const outfit = images[3].request().postDataJSON()
  expect(outfit.prompt).toContain('雨衣')
  expect(outfit.refs.some((ref: { data: string }) => ref.data === frames[0])).toBeTruthy()
  await Promise.all([
    image(
      images.find((r) => r !== first)!,
      1,
    ),
    image(images[3], 1),
  ])
  await expect(center.getByRole('article').filter({ hasText: '已完成' })).toHaveCount(3)
  await button('收起任务中心').click()
  await expect(page.locator('.pr-card .pr-art img')).toHaveCount(4)
  expect(errors).toEqual([])
})
