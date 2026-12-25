import { test, expect, type Page } from '@playwright/test'

async function studio(page: Page) {
  const state = {
    providers: {
      codex: { ready: true, cli: true },
      antigravity: { ready: true, cli: true },
      harness: { ready: false },
      deepseek: { ready: false },
      gemini: { ready: true, api: true, cli: true },
    },
    models: {},
    keys: {},
    media: {
      antigravityImage: true,
      codexImage: true,
      comfyui: {
        ready: true,
        canStart: false,
        port: 8188,
        model: 'wan2.2-ti2v-5b',
        detail: 'Wan 2.2 TI2V 5B 可用',
        images: {
          'z-image-turbo': { ready: true, detail: 'Z-Image 可用', port: 8188 },
          'flux-2-klein-4b': { ready: true, detail: 'Klein 可用', port: 8000 },
        },
      },
    },
  }
  const calls: { path: string; provider: string; model?: string; resolution?: string }[] = []
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/status') return route.fulfill({ json: { value: state } })
    if (path === '/api/start-comfy') {
      Object.assign(state.media.comfyui, {
        ready: true,
        port: 8188,
        canStart: false,
        detail: 'Wan 2.2 TI2V 5B 可用',
      })
      return route.fulfill({ json: { value: state.media.comfyui } })
    }
    if (path === '/api/face-match') return route.fulfill({ json: { value: { faces: [] } } })
    calls.push({ path, ...route.request().postDataJSON() })
    if (path === '/api/image')
      return route.fulfill({
        json: {
          value:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=',
        },
      })
    return route.fulfill({ status: 400, json: { error: '模拟服务停止生成' } })
  })
  await page.goto('/')
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 5000 })
  async function create() {
    await click('上传剧本')
    await click('粘贴文本')
    await field('剧本原文').fill(
      '第 1 集 海风\n场1-1 夜 外 渡轮码头\n出场人物：林晚（黄色雨衣）\n△ 林晚回头望向渡轮。\n林晚：船还没开！',
    )
    await click('进入画布')
  }
  return { state, calls, field, click, create }
}

const styleRequest = {
  prompt: '绛红纸片与金色剪影',
  ratio: '16:9',
  refs: [],
}

async function customStyle(page: Page) {
  const ui = await studio(page)
  await ui.field('创作构想').fill('私人故事原文')
  await ui.click('全部风格')
  await ui.click('自定义风格')
  const dialog = page.getByRole('dialog', { name: '自定义风格' })
  await dialog.getByLabel('风格名称').fill('雪夜剪纸')
  await dialog.getByLabel('风格提示词').fill('绛红纸片与金色剪影')
  return { ...ui, dialog, preview: dialog.getByAltText('风格参考') }
}

test('自定义风格用本机 Klein 生成并保存，重开后可用且不更改默认图片 Agent', async ({ page }) => {
  const { calls, field, click, preview } = await customStyle(page)
  await field('图片生成').selectOption('comfyui')
  await field('图片生成模型').selectOption('flux-2-klein-4b')
  await expect(field('图片生成分辨率')).toBeDisabled()
  expect(calls).toHaveLength(0)
  await click('生成风格图')
  await expect(preview).toHaveAttribute('src', /^data:image\/png;base64,/)
  const image = await preview.getAttribute('src')
  expect(calls).toEqual([
    { ...styleRequest, path: '/api/image', provider: 'comfyui', model: 'flux-2-klein-4b' },
  ])
  expect(JSON.stringify(calls)).not.toMatch(/私人故事原文|data:image/)
  await click('保存并使用')
  await expect(page.locator('.style-card[aria-pressed=true]')).toHaveText('雪夜剪纸')
  await page.getByTitle('生成设置').click()
  await expect(field('图片生成')).toHaveValue('demo')
  await click('完成')
  await page.reload()
  await click('全部风格')
  const saved = page.getByRole('dialog').locator('.style-card').filter({ hasText: '雪夜剪纸' })
  await expect(saved).toHaveAttribute('title', '绛红纸片与金色剪影')
  await expect(saved.locator('img')).toHaveAttribute('src', image!)
  expect(calls).toHaveLength(1)
})

test('自定义风格按本次 Gemini 图片模型和分辨率生成，不携带创作构想或参考图', async ({ page }) => {
  const { calls, field, click, preview, dialog } = await customStyle(page)
  await field('风格名称').clear()
  await expect(dialog.getByRole('button', { name: '生成风格图' })).toBeDisabled()
  await field('图片生成').selectOption('gemini')
  await field('图片生成模型').selectOption('gemini-nano-banana-2.1')
  await field('图片生成分辨率').selectOption('2K')
  expect(calls).toHaveLength(0)
  await click('生成风格图')
  await expect(preview).toBeVisible()
  await expect(field('风格名称')).toHaveValue(styleRequest.prompt)
  expect(calls).toEqual([
    {
      ...styleRequest,
      path: '/api/image',
      provider: 'gemini',
      model: 'gemini-nano-banana-2.1',
      resolution: '2K',
    },
  ])
  expect(JSON.stringify(calls)).not.toMatch(/私人故事原文|data:image/)
})

test('风格重画失败或取消保留上传图，重试成功才替换，上传图不传给 Codex', async ({ page }) => {
  const { field, click, dialog, preview } = await customStyle(page)
  await field('图片生成').selectOption('codex')
  await dialog.locator('.style-upload input').setInputFiles('public/styles/0.jpg')
  await expect(preview).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  const uploaded = await preview.getAttribute('src')
  const requests: unknown[] = []
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/image', async (route) => {
    requests.push(route.request().postDataJSON())
    if (requests.length === 1) return route.fulfill({ status: 503, json: { error: '图片服务暂不可用' } })
    if (requests.length === 2) {
      await pending
      return route.abort()
    }
    if (requests.length === 3) return route.fulfill({ json: { value: 'data:image/png;base64,AAAA' } })
    return route.fallback()
  })
  await click('重新生成')
  await expect(dialog).toContainText('图片服务暂不可用')
  await expect(preview).toHaveAttribute('src', uploaded!)
  await click('重新生成')
  await expect.poll(() => requests.length).toBe(2)
  await expect(field('图片生成')).toBeDisabled()
  await expect(dialog.getByRole('button', { name: '保存并使用' })).toBeDisabled()
  await click('取消生成')
  release()
  await expect(preview).toHaveAttribute('src', uploaded!)
  await click('重新生成')
  await expect(dialog.getByRole('alert')).toContainText('无法解码')
  await expect(preview).toHaveAttribute('src', uploaded!)
  await click('重新生成')
  await expect(preview).toHaveAttribute('src', /^data:image\/png;base64,/)
  expect(requests).toHaveLength(4)
  for (const request of requests) {
    expect(request).toEqual({ ...styleRequest, provider: 'codex' })
    expect(JSON.stringify(request)).not.toMatch(/私人故事原文|data:image/)
  }
})

test('自定义风格仅在点击完善时使用美术统筹配置，结果可编辑和恢复，窄屏无横向滚动', async ({ page }) => {
  const options = { model: 'gpt-6.3-astra', effort: 'high' }
  await page.addInitScript(
    (analyst) =>
      localStorage.setItem(
        'muxu.agent-defaults.v2',
        JSON.stringify({
          agents: { analyst: 'codex' },
          agentOptions: { analyst },
        }),
      ),
    options,
  )
  const { calls, field, click, dialog, preview } = await customStyle(page)
  const texts: { prompt: string }[] = []
  const draft = { name: '剪纸冬夜', prompt: '剪纸层叠，透出金色的光。' }
  await page.route('**/api/text', async (route) => {
    texts.push(route.request().postDataJSON())
    return route.fulfill({ json: { value: JSON.stringify(draft) } })
  })
  await dialog.locator('.style-upload input').setInputFiles('public/styles/0.jpg')
  await expect(preview).toBeVisible()
  const uploaded = await preview.getAttribute('src')
  await expect(field('文字 Agent')).toHaveValue('codex')
  expect(texts).toHaveLength(0)
  await click('完善提示词')
  await expect(field('风格名称')).toHaveValue(draft.name)
  await expect(field('风格提示词')).toHaveValue(draft.prompt)
  expect(texts).toEqual([
    { ...options, provider: 'codex', refs: [], prompt: expect.stringContaining(styleRequest.prompt) },
  ])
  expect(texts[0].prompt).toContain('雪夜剪纸')
  expect(texts[0].prompt).not.toMatch(/私人故事原文|data:image/)
  await dialog.screenshot({ path: test.info().outputPath('style-preview.png') })
  await page.setViewportSize({ width: 360, height: 760 })
  await field('文字 Agent').selectOption('gemini')
  expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1)
  await field('风格提示词').fill('手动修改')
  await click('恢复原文')
  await expect(field('风格名称')).toHaveValue('雪夜剪纸')
  await expect(field('风格提示词')).toHaveValue(styleRequest.prompt)
  await expect(preview).toHaveAttribute('src', uploaded!)
  expect(texts).toHaveLength(1)
  expect(calls).toHaveLength(0)
})

test('自定义风格在本机保存失败后仍可重试，不重复生图', async ({ page }) => {
  const { field, click, dialog, preview, calls } = await customStyle(page)
  await field('图片生成').selectOption('codex')
  await click('生成风格图')
  await expect(preview).toBeVisible()
  const image = await preview.getAttribute('src')
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== 'styles') return put.apply(this, args)
      IDBObjectStore.prototype.put = put
      throw new DOMException('空间不足', 'QuotaExceededError')
    }
  })
  await click('保存并使用')
  await expect(dialog.getByRole('alert')).toContainText('保存失败')
  await expect(preview).toHaveAttribute('src', image!)
  await click('保存并使用')
  await expect(page.locator('.style-card[aria-pressed=true]')).toHaveText('雪夜剪纸')
  expect(calls).toHaveLength(1)
})

test('自定义图片 API 从生成设置手填网关，测试、保存、重载、生图并清除密钥', async ({ page }) => {
  const { state, field, click, create, calls } = await studio(page)
  const key = 'mock-key-for-image-api-only'
  const settings = {
    url: 'https://images.example.test/custom/v2',
    model: 'sample/studio-image',
    protocol: 'gateway',
    size: 'auto',
    references: false,
  }
  const tests: unknown[] = []
  const configs: { customImage?: unknown; customImageKey?: string }[] = []
  const external: string[] = []
  let hasKey = false
  await page.route('https://images.example.test/**', (route) => {
    external.push(route.request().url())
    return route.abort()
  })
  await page.route('**/api/test-image-api', (route) => {
    expect(route.request().method()).toBe('POST')
    tests.push(route.request().postDataJSON())
    return route.fulfill({ json: { value: { models: [settings.model], count: 1, matched: true } } })
  })
  await page.route('**/api/config', (route) => {
    expect(route.request().method()).toBe('POST')
    const config = route.request().postDataJSON()
    configs.push(config)
    if (config.customImageKey !== undefined) hasKey = !!config.customImageKey
    Object.assign(state.media, {
      customImage: {
        ready: hasKey,
        detail: hasKey ? '已配置' : '请填写图片密钥',
        model: settings.model,
        hasKey,
        references: false,
        settings,
      },
    })
    return route.fulfill({ json: { value: state } })
  })
  await page.getByTitle('生成设置').click()
  await field('视频生成分辨率').selectOption('720p')
  await field('图片生成').selectOption('custom')
  await expect(field('视频生成').locator('option[value=custom]')).toHaveCount(0)
  await click('配置图片 API')
  const access = page.getByRole('dialog', { name: '模型接入设置' })
  await expect(access.getByLabel('图片 API 地址', { exact: true })).toBeVisible()
  await expect(access.getByLabel('图片 API 地址', { exact: true })).toBeEditable()
  const panel = access.locator('.image-api')
  await expect(panel.getByRole('button', { name: /预设/ })).toHaveCount(0)
  await field('图片接口格式').selectOption('gateway')
  await expect(field('图片 API 地址')).toHaveValue('')
  await expect(field('图片模型 ID')).toHaveValue('')
  await expect(panel.locator('datalist option')).toHaveCount(0)
  await field('图片 API 地址').fill(settings.url)
  await field('图片模型 ID').fill(settings.model)
  await expect(field('图片接口格式')).toHaveValue('gateway')
  await expect(field('图片接口尺寸')).toHaveValue('auto')
  await expect(field('发送参考图')).not.toBeChecked()
  await expect(field('图片 API Key')).toHaveValue('')
  await panel.screenshot({ path: test.info().outputPath('custom-image-settings.png') })
  await field('图片 API Key').fill(key)
  await click('测试连接')
  await expect(access).toContainText('列表包含该 ID。')
  expect(tests).toHaveLength(1)
  expect(tests[0]).toEqual({ customImage: settings, customImageKey: key })
  expect(configs).toHaveLength(0)
  expect(calls).toHaveLength(0)
  await click('保存设置')
  await expect(access).not.toBeVisible()
  expect(configs[0].customImage).toEqual(settings)
  expect(configs[0].customImageKey).toBe(key)
  await expect(field('图片生成模型')).toHaveValue(settings.model)
  await expect(field('图片生成模型')).toBeDisabled()
  await expect(field('视频生成')).toHaveValue('comfyui')
  await expect(field('视频生成模型')).toHaveValue('wan2.2-ti2v-5b')
  await expect(field('视频生成分辨率')).toHaveValue('720p')
  await click('完成')
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(key)
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await expect.poll(() => configs.length).toBeGreaterThan(1)
  expect(configs.at(-1)?.customImage).toEqual(settings)
  expect(JSON.stringify(configs.slice(1))).not.toContain(key)
  await create()
  await click('分析剧本')
  await expect(field('图片生成')).toHaveValue('custom')
  await expect(field('图片生成模型')).toHaveValue(settings.model)
  await click('确认形式')
  await page.getByRole('button', { name: '生成图片', exact: true }).first().click()
  const confirm = page.getByRole('dialog', { name: '确认制作' })
  await expect(confirm).toContainText('自定义图片 API · ' + settings.model)
  await expect(confirm).toContainText('不发送参考图')
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(1)
  expect(calls).toEqual([
    {
      path: '/api/image',
      provider: 'custom',
      prompt: expect.stringContaining('只出一张图'),
      ratio: expect.any(String),
      refs: [],
    },
  ])
  expect(JSON.stringify(calls)).not.toContain(key)
  await click('助手分工')
  await click('配置图片 API')
  await expect(field('图片 API 地址')).toHaveValue(settings.url)
  await expect(field('图片模型 ID')).toHaveValue(settings.model)
  await expect(field('图片 API Key')).toHaveValue('')
  await click('清除图片密钥')
  await click('保存设置')
  await expect(access).not.toBeVisible()
  expect(configs.at(-1)).toMatchObject({ customImage: settings, customImageKey: '' })
  await expect(page.getByRole('dialog', { name: '创作助手分工' })).toContainText('请填写图片密钥')
  await expect(field('视频生成分辨率')).toHaveValue('720p')
  expect(external).toEqual([])
})

test('自定义模型 ID 可手填图片 API，拒绝地址参数，切换协议清除密钥和参考图授权', async ({ page }) => {
  const { click, calls } = await studio(page)
  await click('模型接入')
  const access = page.getByRole('dialog', { name: '模型接入设置' })
  await access.locator('summary').filter({ hasText: '自定义模型 ID' }).click()
  await access.getByRole('button', { name: '添加自定义图片 API', exact: true }).click()
  await expect(access.getByLabel('图片 API 地址', { exact: true })).toBeVisible()
  await expect(access.getByLabel('图片 API 地址', { exact: true })).toBeEditable()
  await expect(access.getByLabel('图片模型 ID', { exact: true })).toBeEditable()
  await expect(access.getByLabel('图片 API Key', { exact: true })).toBeEditable()
  await page.setViewportSize({ width: 760, height: 600 })
  await access.getByLabel('图片接口格式', { exact: true }).selectOption('gateway')
  await access.getByLabel('图片模型 ID', { exact: true }).fill('sample/studio-image')
  await access.getByLabel('图片 API Key', { exact: true }).fill('fake-local')
  await access
    .getByLabel('图片 API 地址', { exact: true })
    .fill('https://images.example.test/custom/v2?param=invalid')
  await expect(access.getByLabel('图片 API Key', { exact: true })).toHaveValue('')
  await click('保存并返回')
  await expect(access.getByRole('alert')).toContainText('地址中不要包含参数')
  await access.getByLabel('图片 API 地址', { exact: true }).fill('https://images.example.test/custom/v2')
  await access.getByLabel('发送参考图', { exact: true }).check()
  await expect(access.locator('.image-api')).toContainText('上传参考图')
  const size = access.getByLabel('图片接口尺寸', { exact: true })
  await size.selectOption('ratio')
  await access.getByLabel('分辨率参数', { exact: true }).selectOption('quality')
  await access.getByLabel('图片接口分辨率', { exact: true }).selectOption('2K')
  await access.getByLabel('参考图参数', { exact: true }).selectOption('image')
  await expect(size).toHaveValue('ratio')
  await access.getByLabel('分辨率参数', { exact: true }).selectOption('size')
  await expect(size).toBeDisabled()
  await expect(size).toHaveValue('auto')
  await expect(access.getByLabel('图片接口分辨率', { exact: true })).toHaveValue('2K')
  await expect(access.getByLabel('参考图参数', { exact: true })).toHaveValue('image')
  expect(await access.locator('.image-api').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await access.getByLabel('图片 API Key', { exact: true }).fill('fake-local')
  await access.getByLabel('图片接口格式', { exact: true }).selectOption('images')
  await expect(access.getByLabel('分辨率参数', { exact: true })).toHaveCount(0)
  await expect(size).toBeEnabled()
  await expect(access.getByLabel('图片 API Key', { exact: true })).toHaveValue('')
  await expect(access.getByLabel('发送参考图', { exact: true })).not.toBeChecked()
  expect(await access.locator('.image-api').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(calls).toHaveLength(0)
})

test('A14B 独立检测并保存，5B 缺失时仍由 Klein 合成一张首帧后交给 A14B', async ({ page }) => {
  const { state, field, click, create, calls } = await studio(page)
  const model = 'wan2.2-i2v-a14b-q4-k-m'
  const large = { ready: false, detail: '缺少 A14B 文件', port: 8000 }
  const small = { ready: true, detail: '5B 已安装', port: 8188 }
  Object.assign(state.media.comfyui, { videos: { [model]: large, 'wan2.2-ti2v-5b': small } })
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await expect(field('视频生成模型')).toHaveValue('wan2.2-ti2v-5b')
  await field('图片生成').selectOption('codex')
  await field('视频生成模型').selectOption(model)
  await expect(page.getByRole('dialog')).toContainText('缺少 A14B 文件')
  await expect(field('视频采样模式')).toHaveValue('lightx2v')
  await field('视频采样模式').selectOption('standard')
  await field('视频生成分辨率').selectOption('720p')
  await click('检查接入')
  const section = page.getByLabel('Wan 2.2 I2V A14B Q4_K_M', { exact: true })
  await expect(section).toContainText('本机视频待接入')
  await expect(page.getByLabel('本机视频服务')).toContainText('本机视频已就绪')
  await expect(page.getByLabel('本机 ComfyUI')).toContainText('npm run comfy:14b')
  Object.assign(large, { ready: true, detail: 'A14B 可用' })
  Object.assign(small, { ready: false, detail: '缺少 5B' })
  Object.assign(state.media.comfyui, { ready: false, detail: '缺少 5B' })
  await click('刷新状态')
  await expect(section).toContainText('本机视频已就绪')
  await expect(section).toContainText('127.0.0.1:8000')
  await expect(page.getByLabel('本机视频服务')).toContainText('本机视频待接入')
  await click('取消')
  await click('完成')
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await create()
  await click('助手分工')
  await expect(field('图片生成')).toHaveValue('codex')
  await expect(field('视频生成模型')).toHaveValue(model)
  await expect(field('视频生成分辨率')).toHaveValue('720p')
  await expect(page.getByRole('dialog')).toContainText('A14B 仅支持图生视频')
  await expect(field('视频采样模式')).toHaveValue('standard')
  await click('完成')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('生成视频')
  const dialog = page.getByRole('dialog', { name: '确认生成视频' })
  await expect(dialog).toContainText('Wan 2.2 I2V A14B Q4_K_M · 720p')
  await expect(dialog).toContainText('标准 · 20 步')
  await expect(dialog).toContainText('自动合成 1 张首帧')
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls).toHaveLength(2)
  expect(calls[0]).toMatchObject({ path: '/api/image', provider: 'comfyui', model: 'flux-2-klein-4b' })
  expect(calls[1]).toMatchObject({
    path: '/api/video',
    provider: 'comfyui',
    model,
    resolution: '720p',
    lightx2v: false,
    refs: [{ type: 'image' }],
  })
})

test('LightX2V 仅用于 A14B，缺权重时有提示，刷新及重启保留选择，传入生成请求', async ({ page }) => {
  const { state, field, click, create, calls } = await studio(page)
  const model = 'wan2.2-i2v-a14b-q4-k-m'
  const mode = field('视频采样模式')
  const fast = { ready: false, detail: '请运行 npm run comfy:lightx2v 后刷新状态。', port: 8000 }
  Object.assign(state.media.comfyui, {
    videos: { [model]: { ready: true, detail: '14B', port: 8000 } },
    lightx2v: fast,
  })
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await expect(mode).toHaveCount(0)
  await field('视频生成模型').selectOption(model)
  await expect(mode).toHaveValue('lightx2v')
  await expect(page.getByRole('dialog')).toContainText('npm run comfy:lightx2v')
  await field('视频生成分辨率').selectOption('720p')
  await expect(mode).toHaveValue('lightx2v')
  await click('检查接入')
  fast.ready = true
  await click('刷新状态')
  await expect(page.getByRole('dialog', { name: '模型接入设置' })).toContainText('LightX2V 4 步加速已就绪')
  await click('取消')
  await click('完成')
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await create()
  await click('助手分工')
  await expect(mode).toHaveValue('lightx2v')
  await field('视频生成模型').selectOption('wan2.2-ti2v-5b')
  await expect(mode).toHaveCount(0)
  await field('视频生成模型').selectOption(model)
  await expect(mode).toHaveValue('lightx2v')
  await click('完成')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('生成视频')
  await expect(page.getByRole('dialog', { name: '确认生成视频' })).toContainText('LightX2V 加速 · 4 步')
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls[1]).toMatchObject({
    path: '/api/video',
    model,
    provider: 'comfyui',
    lightx2v: true,
    resolution: '720p',
  })
})

test('已有 8188 的 5B 服务时可单独启动 8000 的 A14B，刷新后两者均就绪', async ({ page }) => {
  const { state, field, click, calls } = await studio(page)
  const model = 'wan2.2-i2v-a14b-q4-k-m'
  const comfy = state.media.comfyui
  const large = { ready: false, detail: '当前服务不支持 GGUF', port: 8188 }
  Object.assign(comfy, {
    canStart14: true,
    videos: { 'wan2.2-ti2v-5b': { ready: true, detail: '5B 可用', port: 8188 }, [model]: large },
  })
  const starts: unknown[] = []
  await page.route('**/api/start-comfy', async (route) => {
    starts.push(route.request().postDataJSON())
    Object.assign(large, { ready: true, detail: 'A14B 可用', port: 8000 })
    Object.assign(comfy, { canStart14: false })
    await route.fulfill({ json: { value: comfy } })
  })
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await field('视频生成模型').selectOption(model)
  await click('检查接入')
  const smallService = page.getByLabel('本机视频服务')
  const largeService = page.getByLabel('Wan 2.2 I2V A14B Q4_K_M', { exact: true })
  const start = page.getByRole('button', { name: '启动 14B 服务', exact: true })
  await expect(smallService).toContainText('本机视频已就绪')
  await expect(largeService).toContainText('本机视频待接入')
  await start.click()
  await expect(largeService).toContainText('本机视频已就绪')
  expect(starts).toEqual([{ model }])
  await click('刷新状态')
  await expect(page.getByText('已刷新连接状态。')).toBeVisible()
  await expect(start).toHaveCount(0)
  await expect(smallService).toContainText('本机视频已就绪')
  await expect(smallService).toContainText('127.0.0.1:8188')
  await expect(largeService).toContainText('本机视频已就绪')
  await expect(largeService).toContainText('127.0.0.1:8000')
  expect(calls).toHaveLength(0)
})

test('角色和场景在 Klein 合成专用首帧，Wan 优先使用已确认的画面', async ({ page }) => {
  const { field, click, create, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  await expect(field('视频生成')).toHaveValue('comfyui')
  await click('完成')
  await create()
  await click('分析剧本')
  await click('确认形式')
  await page.getByRole('button', { name: /^补齐形象与场景图/ }).click()
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(2)
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('设置首帧')
  await page.route(
    '**/api/image',
    async (route) => {
      await expect(page.getByText(/出队后上限 60 分钟/)).toBeVisible()
      await click('停止合成')
      await route.abort()
    },
    { times: 1 },
  )
  await click('本机合成首帧')
  await expect(page.getByRole('button', { name: '本机合成首帧' })).toBeEnabled()
  await expect(page.getByRole('button', { name: '应用首帧' })).toBeDisabled()
  await click('本机合成首帧')
  await click('应用首帧')
  expect(calls[0]).toMatchObject({
    path: '/api/image',
    provider: 'comfyui',
    model: 'flux-2-klein-4b',
    refs: [{ type: 'image' }, { type: 'image' }],
  })
  await expect(page.getByAltText('专用首帧')).toBeVisible()
  await click('生成视频')
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls).toHaveLength(2)
  expect(calls[1]).toMatchObject({ path: '/api/video', provider: 'comfyui', refs: [{ name: '镜头首帧' }] })
})

test('图片和视频分工独立切换，默认值和项目各自自动保存', async ({ page }) => {
  const { field, click, create, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  const image = field('图片生成')
  const imageModel = field('图片生成模型')
  const size = field('图片生成分辨率')
  const video = field('视频生成')
  await expect(image).toHaveValue('demo')
  await expect(imageModel).toBeDisabled()
  await expect(video).toHaveValue('comfyui')
  await expect(field('视频生成模型')).toHaveValue('wan2.2-ti2v-5b')
  await expect(field('视频生成分辨率')).toHaveValue('480p')
  await expect(video.locator('option[value=antigravity]')).toHaveCount(0)
  await expect(video.locator('option[value=codex]')).toHaveCount(0)
  await expect(image.locator('option[value=antigravity]')).toContainText('试用')
  await image.selectOption('gemini')
  await imageModel.selectOption('gemini-nano-banana-3')
  await size.selectOption('8K')
  await imageModel.selectOption('gemini-nano-banana-2.1')
  await expect(size).toHaveValue('')
  await size.selectOption('2K')
  await video.selectOption('gemini')
  await field('视频生成模型').selectOption('gemini-omni-1.2-flash')
  await field('视频生成分辨率').selectOption('720p')
  await field('剧本编剧').selectOption('codex')
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.getByRole('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth)).toBeTruthy()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await page.getByTitle('生成设置').click()
  await expect(imageModel).toHaveValue('gemini-nano-banana-2.1')
  await expect(size).toHaveValue('2K')
  await expect(field('视频生成分辨率')).toHaveValue('720p')
  await click('完成')
  await create()
  await click('助手分工')
  await image.selectOption('antigravity')
  await expect(imageModel).toHaveValue('')
  await expect(size).toBeDisabled()
  await expect(field('剧本编剧')).toHaveValue('codex')
  await click('完成')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('助手分工')
  await expect(image).toHaveValue('antigravity')
  await expect(field('视频生成分辨率')).toHaveValue('720p')
  await click('完成')
  await click('返回工作室')
  await page.getByTitle('生成设置').click()
  await expect(size).toHaveValue('2K')
  expect(calls).toHaveLength(0)
})

test('图片单独使用已登录的 CLI，确认视频时只提交视频模型、尺寸和镜头时长', async ({ page }) => {
  const { field, click, create, calls } = await studio(page)
  await create()
  await click('助手分工')
  await field('视频生成').selectOption('gemini')
  await field('视频生成模型').selectOption('gemini-omni-1.2-flash')
  await field('视频生成分辨率').selectOption('1080p')
  await click('完成')
  await click('分析剧本')
  await field('图片生成').selectOption('antigravity')
  await click('确认形式')
  await page.getByRole('button', { name: '生成图片', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Antigravity')
  await expect(dialog).toContainText('会消耗账号图片额度，CLI 可能自动重试。')
  await expect(dialog).toContainText('参考图')
  await expect(dialog).not.toContainText('不发送图片')
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(1)
  expect(calls[0]).toMatchObject({ path: '/api/image', provider: 'antigravity' })
  expect(calls[0]).not.toHaveProperty('model')
  expect(calls[0]).not.toHaveProperty('resolution')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('生成视频')
  await expect(dialog).toContainText('Gemini Omni 1.2 Flash')
  await expect(dialog).toContainText('1080p')
  expect(calls).toHaveLength(1)
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls[1]).toMatchObject({
    path: '/api/video',
    provider: 'gemini',
    model: 'gemini-omni-1.2-flash',
    resolution: '1080p',
    seconds: expect.any(Number),
  })
})

test('媒体服务丢失时保留原选择，Gemini 文本 CLI 登录不能代替图片密钥', async ({ page }) => {
  const { state, field, click, create, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  await field('图片生成').selectOption('antigravity')
  state.media.antigravityImage = false
  state.providers.gemini.api = false
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await expect(field('图片生成')).toHaveValue('antigravity')
  await expect(page.getByRole('dialog')).toContainText('请刷新状态或重新选择')
  await field('图片生成').selectOption('gemini')
  await click('完成')
  await create()
  await click('分析剧本')
  await click('确认形式')
  await page.getByRole('button', { name: '生成图片', exact: true }).first().click()
  await expect(page.getByRole('dialog', { name: '创作助手分工' })).toContainText('请配置 Gemini API Key')
  await click('检查接入')
  await expect(page.getByRole('dialog', { name: '模型接入设置' })).toBeVisible()
  expect(calls).toHaveLength(0)
})

test('Codex 图片与本机视频分别保存，确认时区分账号额度和本地计算', async ({ page }) => {
  const { state, field, click, create, calls } = await studio(page)
  state.providers.gemini.api = false
  await page.getByTitle('生成设置').click()
  await expect(field('图片生成').locator('option[value=comfyui]')).toHaveCount(1)
  await field('图片生成').selectOption('codex')
  await expect(field('图片生成模型')).toBeDisabled()
  await expect(field('视频生成')).toHaveValue('comfyui')
  await expect(field('视频生成模型')).toHaveValue('wan2.2-ti2v-5b')
  await expect(field('视频生成分辨率')).toHaveValue('480p')
  await field('视频生成分辨率').selectOption('720p')
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await expect(field('图片生成')).toHaveValue('codex')
  await expect(field('视频生成分辨率')).toHaveValue('720p')
  await click('完成')
  await create()
  await click('助手分工')
  await field('视频生成分辨率').selectOption('480p')
  await click('完成')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await click('助手分工')
  await expect(field('视频生成分辨率')).toHaveValue('480p')
  await click('完成')
  await click('分析剧本')
  await click('确认形式')
  await page.getByRole('button', { name: '生成图片', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Codex CLI')
  await expect(dialog).toContainText('ChatGPT 登录')
  await expect(dialog).toContainText('Codex 本机目录')
  await expect(dialog).toContainText('参考图')
  await expect(dialog).toContainText('额度')
  await expect(dialog).not.toContainText('不发送图片')
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(1)
  expect(calls[0]).toMatchObject({ path: '/api/image', provider: 'codex' })
  expect(calls[0]).not.toHaveProperty('model')
  await click('制作分镜')
  await expect(page.getByLabel('单镜最长')).toBeDisabled()
  await expect(page.getByLabel('单镜最长')).toHaveValue('5')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('生成视频')
  await expect(dialog).toContainText('本机 ComfyUI')
  await expect(dialog).toContainText('首帧')
  await expect(dialog).toContainText('480p')
  await expect(dialog).not.toContainText('可能消耗订阅额度')
  await expect(dialog).not.toContainText('Google')
  expect(calls).toHaveLength(1)
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls).toHaveLength(3)
  expect(calls[1]).toMatchObject({
    path: '/api/image',
    provider: 'comfyui',
    model: 'flux-2-klein-4b',
  })
  expect(calls[2]).toMatchObject({
    path: '/api/video',
    provider: 'comfyui',
    model: 'wan2.2-ti2v-5b',
    resolution: '480p',
    refs: [{ type: 'image', data: expect.stringMatching(/^data:image\/png;base64,/) }],
  })
})

test('ComfyUI 图片独立保存，Z-Image 纯文本，Klein 发送风格参考，均不发送分辨率', async ({ page }) => {
  const { state, field, click, create, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  await field('图片生成').selectOption('comfyui')
  await expect(field('图片生成模型')).toHaveValue('z-image-turbo')
  await expect(field('图片生成分辨率')).toBeDisabled()
  state.media.comfyui.ready = false
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await create()
  await click('分析剧本')
  await expect(field('图片生成模型')).toHaveValue('z-image-turbo')
  await click('确认形式')
  const generate = page.getByRole('button', { name: '生成图片', exact: true }).first()
  const dialog = page.getByRole('dialog')
  await generate.click()
  await expect(dialog).toContainText('Z-Image Turbo')
  await expect(dialog).toContainText('本机 ComfyUI，不发送参考图')
  await expect(dialog).toContainText('不会自动改用付费服务')
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(1)
  expect(calls[0]).toMatchObject({
    path: '/api/image',
    provider: 'comfyui',
    model: 'z-image-turbo',
    refs: [],
    ratio: expect.any(String),
  })
  expect(calls[0]).not.toHaveProperty('resolution')
  await click('助手分工')
  await field('图片生成模型').selectOption('flux-2-klein-4b')
  await expect(field('图片生成分辨率')).toBeDisabled()
  await click('完成')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  const klein = state.media.comfyui.images['flux-2-klein-4b']
  Object.assign(klein, { ready: false, detail: '缺少 Klein 权重' })
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await click('查看制作资产')
  await generate.click()
  await expect(field('图片生成模型')).toHaveValue('flux-2-klein-4b')
  await expect(dialog).toContainText('缺少 Klein 权重')
  expect(calls).toHaveLength(1)
  await dialog
    .locator('.agent-row')
    .filter({ has: field('图片生成') })
    .getByRole('button', { name: '检查接入' })
    .click()
  await expect(page.getByLabel('Z-Image Turbo')).toContainText('本机图片已就绪')
  const model = page.getByLabel('FLUX.2 Klein 4B')
  await expect(model).toContainText('本机图片待接入')
  await expect(page.getByLabel('本机 ComfyUI')).toContainText('npm run comfy:images')
  Object.assign(klein, { ready: true, detail: 'Klein 可用' })
  await click('刷新状态')
  await expect(model).toContainText('127.0.0.1:8000')
  await expect(model).toContainText('本机图片已就绪')
  await click('取消')
  await click('完成')
  await generate.click()
  await expect(dialog).toContainText('FLUX.2 Klein 4B')
  await expect(dialog).toContainText('最多两张参考图')
  await click('确认生成')
  await expect(page.getByTitle('查看大图')).toHaveCount(2)
  expect(calls[1]).toMatchObject({
    path: '/api/image',
    provider: 'comfyui',
    model: 'flux-2-klein-4b',
    refs: [{ name: '风格参考' }],
  })
  expect(calls[1]).not.toHaveProperty('resolution')
})

test('ComfyUI 失联时保留设置、阻止提交，刷新接入状态后可以再次确认', async ({ page }) => {
  const { state, field, click, create, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  await field('视频生成').selectOption('comfyui')
  await click('完成')
  await create()
  state.media.comfyui.ready = false
  state.media.comfyui.detail = '本机缺少视频模型'
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('生成视频')
  await expect(field('视频生成')).toHaveValue('comfyui')
  await expect(page.getByRole('dialog')).toContainText('本机缺少视频模型')
  await click('检查接入')
  const service = page.getByLabel('本机视频服务')
  await expect(service).toContainText('本机视频待接入')
  await expect(service).toContainText('本机缺少视频模型')
  state.media.comfyui.ready = true
  state.media.comfyui.detail = 'Wan 2.2 TI2V 5B 可用'
  await click('刷新状态')
  await expect(service).toContainText('本机视频已就绪')
  await expect(service).toContainText('127.0.0.1:8188')
  await click('取消')
  await click('完成')
  await click('生成视频')
  await expect(page.getByRole('dialog', { name: '确认生成视频' })).toContainText('本机 ComfyUI')
  await expect(page.getByRole('dialog')).toContainText('首帧')
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls).toHaveLength(2)
  expect(calls[0]).toMatchObject({ path: '/api/image', provider: 'comfyui', model: 'flux-2-klein-4b' })
  expect(calls[1]).toMatchObject({ path: '/api/video', provider: 'comfyui', refs: [{ type: 'image' }] })
})

test('检测到便携版时可在模型接入中启动 ComfyUI，不会自动生成视频', async ({ page }) => {
  const { state, field, click, calls } = await studio(page)
  Object.assign(state.media.comfyui, { ready: false, port: 0, canStart: true, detail: '待启动' })
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await expect(field('视频生成')).toHaveValue('comfyui')
  await expect(field('视频生成').locator('option:checked')).toContainText('待接入')
  await expect(field('视频生成模型')).toHaveValue('wan2.2-ti2v-5b')
  await expect(field('视频生成分辨率')).toHaveValue('480p')
  await click('检查接入')
  const service = page.getByLabel('本机 ComfyUI')
  await expect(service).toContainText('待启动')
  await click('启动本机 ComfyUI')
  await expect(service).toContainText('本机视频已就绪')
  await expect(service).toContainText('127.0.0.1:8188')
  await expect(service).not.toContainText('启动本机 ComfyUI')
  await click('取消')
  await expect(field('视频生成')).toHaveValue('comfyui')
  await expect(page.getByRole('dialog')).toContainText('本机渲染')
  expect(calls).toHaveLength(0)
})

test('批量确认页可先启动本机服务，缺 Klein 时允许用指定首帧单独生成', async ({ page }) => {
  const { state, click, create, calls } = await studio(page)
  Object.assign(state.media.comfyui, { ready: false, canStart: true, port: 0 })
  state.media.comfyui.images['flux-2-klein-4b'].ready = false
  await page.reload()
  await create()
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('批量生成视频')
  const dialog = page.getByRole('dialog', { name: '确认生成视频' })
  await click('启动本机 ComfyUI')
  await expect(dialog).toContainText('FLUX.2 Klein 4B 未就绪')
  await expect(dialog.getByRole('button', { name: '确认生成' })).toHaveCount(0)
  expect(calls).toHaveLength(0)
  await dialog.getByRole('button', { name: '关闭' }).click()
  await click('设置首帧')
  await page
    .getByRole('dialog')
    .locator('input[type=file]')
    .setInputFiles({
      name: 'frame.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=',
        'base64',
      ),
    })
  await click('应用首帧')
  await click('生成视频')
  await expect(dialog).toContainText('使用手动指定首帧')
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls.map((c) => c.path)).toEqual(['/api/video'])
})

test('已有超长镜头时，单镜与批量生成都在提交给 ComfyUI 前提示调整', async ({ page }) => {
  const { field, click, create, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  await field('视频生成').selectOption('demo')
  await click('完成')
  await create()
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('编辑镜头')
  await field('时长（秒）').fill('8')
  await click('保存镜头')
  await click('助手分工')
  await field('视频生成').selectOption('comfyui')
  await click('完成')
  await click('生成本集视频')
  await expect(page.getByText(/ComfyUI 单镜最长 5 秒，请在/)).toBeVisible()
  await click('生成视频')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(calls).toHaveLength(0)
})

test('只有文字登录时保留原 Codex 生图设置，提示 ChatGPT 登录及首次安装本机服务', async ({ page }) => {
  const { state, field, click, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  await field('图片生成').selectOption('codex')
  state.media.codexImage = false
  state.media.comfyui.ready = false
  state.media.comfyui.port = 0
  state.media.comfyui.detail = '本机未发现 ComfyUI'
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await expect(field('图片生成')).toHaveValue('codex')
  await expect(page.getByRole('dialog')).toContainText('请刷新状态或重新选择')
  await page
    .locator('.agent-row')
    .filter({ has: field('图片生成') })
    .getByRole('button', { name: '检查接入' })
    .click()
  await expect(page.getByRole('dialog', { name: '模型接入设置' })).toContainText('无法直接使用 API Key')
  const service = page.getByLabel('本机 ComfyUI')
  await expect(service).toContainText('npm run comfy:setup')
  await expect(service).toContainText('npm run comfy:start')
  expect(calls).toHaveLength(0)
})
