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

test('角色和场景在 Klein 合成专用首帧，Wan 优先使用已确认的画面', async ({ page }) => {
  const { field, click, create, calls } = await studio(page)
  await page.getByTitle('生成设置').click()
  await field('视频生成').selectOption('comfyui')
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
  await field('视频生成').selectOption('comfyui')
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
  await expect(dialog).toContainText('首帧参考图')
  await expect(dialog).toContainText('480p')
  await expect(dialog).not.toContainText('可能消耗订阅额度')
  await expect(dialog).not.toContainText('Google')
  expect(calls).toHaveLength(1)
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls).toHaveLength(2)
  expect(calls[1]).toMatchObject({
    path: '/api/video',
    provider: 'comfyui',
    model: 'wan2.2-ti2v-5b',
    resolution: '480p',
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
  await click('检查接入')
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
  await expect(page.getByRole('dialog')).toContainText('没有素材图时按提示词生成')
  expect(calls).toHaveLength(0)
  await click('确认生成')
  await expect(page.getByText('模拟服务停止生成')).toBeVisible()
  expect(calls[0]).toMatchObject({ path: '/api/video', provider: 'comfyui', refs: [] })
})

test('检测到便携版时可在模型接入中启动 ComfyUI，不会自动生成视频', async ({ page }) => {
  const { state, field, click, calls } = await studio(page)
  Object.assign(state.media.comfyui, { ready: false, port: 0, canStart: true, detail: '待启动' })
  await page.reload()
  await page.getByRole('button', { name: '本地工作区' }).waitFor()
  await page.getByTitle('生成设置').click()
  await field('视频生成').selectOption('comfyui')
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

test('已有超长镜头时，单镜与批量生成都在提交给 ComfyUI 前提示调整', async ({ page }) => {
  const { field, click, create, calls } = await studio(page)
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
  await click('检查接入')
  await expect(page.getByRole('dialog', { name: '模型接入设置' })).toContainText('无法直接使用 API Key')
  const service = page.getByLabel('本机 ComfyUI')
  await expect(service).toContainText('npm run comfy:setup')
  await expect(service).toContainText('npm run comfy:start')
  expect(calls).toHaveLength(0)
})
