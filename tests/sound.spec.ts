import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { testVideo } from './videoFixture.ts'

function tone(hz: number) {
  const n = 16000
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(n, 24)
  b.writeUInt32LE(n * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++)
    b.writeInt16LE(Math.round(7000 * Math.sin((2 * Math.PI * hz * i) / n)), 44 + 2 * i)
  return 'data:audio/wav;base64,' + b.toString('base64')
}
test('本机对白、旁白和音乐随项目保存，口型失败保留原片，导出包含混音', async ({ page }) => {
  test.setTimeout(100000)
  const calls: string[] = []
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.route('**/api/sound-status', (r) =>
    r.fulfill({
      json: {
        value: Object.fromEntries(
          ['speech', 'sync', 'music'].map((k) => [k, { ready: true, detail: '已就绪' }]),
        ),
      },
    }),
  )
  await page.route('**/api/sound', async (r) => {
    const data = r.request().postDataJSON()
    calls.push(data.kind)
    const wait = page.locator('.snd-action small').filter({ hasText: '已等待' })
    await expect(wait).toContainText(data.kind === 'sync' ? '出队后上限 90 分钟' : '出队后上限 60 分钟')
    if (data.kind === 'sync') {
      expect(data).not.toHaveProperty('mouth')
      expect(data.video).toMatch(/^data:video\/webm/)
      expect(data.audio).toMatch(/^data:audio\/wav/)
      return r.fulfill({ status: 400, json: { error: '未检测到正脸' } })
    }
    return r.fulfill({ json: { value: tone(data.kind === 'speech' ? 440 : 330) } })
  })
  await page.route(/\/api\/(text|image|video)$/, (route) => route.abort())
  await page.goto('/')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('视频生成', { exact: true }).selectOption('demo')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 海风\n场1-1 夜 外 渡轮码头\n出场人物：林晚（黄色雨衣）\n林晚：船还没开！')
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('生成本集预演')
  await click('确认预演')
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 540, { timeout: 30000 })
  await click('配音与配乐')
  await page.getByLabel('配音文本').fill('船还没开！')
  await click('生成配音')
  await expect(page.getByText('下载配音', { exact: true })).toBeVisible()
  await page.getByLabel('口型模型').selectOption('musetalk')
  await click('同步口型')
  await expect(page.getByText('未检测到正脸')).toBeVisible()
  await page.getByLabel('配音类型').selectOption('narration')
  await expect(page.getByRole('button', { name: '同步口型' })).toBeDisabled()
  await click('生成配音')
  await click('生成音乐')
  await expect(page.getByText('下载音乐', { exact: true })).toBeVisible()
  await click('生成本镜环境音')
  await expect(page.getByLabel('试听环境音')).toHaveJSProperty('readyState', 4)
  await page.getByLabel('环境音量').fill('0.65')
  await expect(page.getByLabel('试听环境音')).toHaveJSProperty('volume', 0.65)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('剪辑')
  await expect(page.locator('video')).toHaveJSProperty('muted', true)
  await click('配音与配乐')
  await expect(page.getByLabel('配音类型')).toHaveValue('narration')
  await expect(page.locator('audio')).toHaveCount(3)
  await expect(page.getByLabel('环境音量')).toHaveValue('0.65')
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement)
        document.body.dataset['layer' + Math.round(this.volume * 100)] = 'playing'
      return play.call(this)
    }
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      document.body.dataset.layers = String(Number(document.body.dataset.layers || 0) + 1)
      start.apply(this, args)
    }
  })
  await click('从头连播')
  for (const volume of [100, 65, 20])
    await expect(page.locator('body')).toHaveAttribute('data-layer' + volume, 'playing')
  const download = page.waitForEvent('download', { timeout: 40000 })
  await click('导出本集')
  const file = await readFile(await (await download).path())
  await expect(page.locator('body')).toHaveAttribute('data-layers', '3')
  const sound = await page.evaluate(async (data) => {
    const ac = new AudioContext()
    try {
      const buf = await ac.decodeAudioData(Uint8Array.from(atob(data), (s) => s.charCodeAt(0)).buffer)
      const a = buf.getChannelData(0)
      function power(hz: number, from: number, to: number) {
        let real = 0,
          imag = 0,
          max = 0
        const span = Math.floor(buf.sampleRate / 10)
        for (
          let k = Math.floor(from * buf.sampleRate);
          k + span < Math.min(a.length, to * buf.sampleRate);
          k += span
        ) {
          real = 0
          imag = 0
          for (let i = k; i < k + span; i++) {
            real += a[i] * Math.cos((2 * Math.PI * i * hz) / buf.sampleRate)
            imag += a[i] * Math.sin((2 * Math.PI * i * hz) / buf.sampleRate)
          }
          max = Math.max(max, Math.hypot(real, imag) / span)
        }
        return max
      }
      return [power(440, 0, 1.5), power(330, 1.5, 3)]
    } finally {
      await ac.close()
    }
  }, file.toString('base64'))
  expect(sound[0]).toBeGreaterThan(0.01)
  expect(sound[1]).toBeGreaterThan(0.002)
  expect(calls).toEqual(['speech', 'sync', 'speech', 'music'])
})

test('镜头后期独立选择减闪、超分和补帧，失败保留结果，撤销恢复口型，重配音清理过期后期', async ({ page }) => {
  test.setTimeout(90_000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const modal = page.getByRole('dialog', { name: '后期处理' })
  const open = () => click('后期处理')
  const close = async () => {
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  }
  const options = { deflicker: true, upscale: false, interpolate: true, ready: true, detail: '本机处理' }
  const available = { ready: true, detail: '已就绪' }
  const { video } = testVideo()
  const synced = video.replace('video/webm', 'video/mp4')
  let mouth: { x: number; y: number; width: number } | undefined
  const requests: Record<string, unknown>[] = []
  let fail = false
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/api/status') return r.fulfill({ json: { value: { providers: {}, keys: {}, models: {} } } })
    if (path === '/api/sound-status')
      return r.fulfill({
        json: { value: { postprocess: options, speech: available, sync: available, music: available } },
      })
    if (path !== '/api/sound') return r.abort()
    const data = r.request().postDataJSON()
    if (data.kind === 'speech') return r.fulfill({ json: { value: tone(440) } })
    if (data.kind === 'sync') {
      mouth = data.mouth
      return r.fulfill({ json: { value: synced } })
    }
    requests.push(data)
    if (fail) return r.fulfill({ status: 400, json: { error: '可用显存不足' } })
    const value = { video: synced, width: 960, height: 1708, fps: 32, seconds: 3 }
    return r.fulfill({ json: { value } })
  })
  await page.goto('/')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('视频生成', { exact: true }).selectOption('demo')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 送别\n场1-1 夜 外 渡轮码头\n出场人物：林晚\n林晚：船还没开！')
  for (const name of ['进入画布', '分析剧本', '确认形式', '制作分镜', '生成第 1 集分镜', '编辑分镜'])
    await click(name)
  await open()
  const apply = button('处理本镜')
  const deflicker = modal.getByLabel('减闪')
  const upscale = modal.getByLabel('2× 超分辨率')
  const interpolate = modal.getByLabel('2× 补帧')
  await expect(modal).toContainText('请先生成本镜视频')
  await expect(apply).toBeDisabled()
  await close()
  await click('生成本集预演')
  await click('确认预演')
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 540, { timeout: 30_000 })
  await open()
  await expect(deflicker).not.toBeChecked()
  await expect(upscale).toBeDisabled()
  await expect(apply).toBeDisabled()
  await deflicker.check()
  await apply.click()
  await expect(modal).toContainText('已应用')
  const original = requests[0].video
  expect(original).toMatch(/^data:video\/webm/)
  expect(requests[0]).toEqual({
    kind: 'postprocess',
    deflicker: true,
    upscale: false,
    interpolate: false,
    video: original,
  })
  options.upscale = true
  await click('刷新组件')
  await upscale.check()
  await interpolate.check()
  await apply.click()
  await expect(modal).toContainText('减闪 · 2× 补帧 · 2× 超分 · 960×1708 · 32 fps')
  expect(requests[1]).toEqual({
    kind: 'postprocess',
    deflicker: true,
    upscale: true,
    interpolate: true,
    video: original,
  })
  await click('看处理前')
  await expect(modal.locator('video')).toHaveJSProperty('videoWidth', 540)
  await click('看处理结果')
  await modal.screenshot({ path: test.info().outputPath('postprocess.png') })
  await close()
  await page.reload()
  await click('剪辑')
  await expect(page.locator('.pr-origin')).toContainText('960×1708 · 32 fps')
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96)
  await page.evaluate(() => {
    const originalCapture = HTMLCanvasElement.prototype.captureStream
    HTMLCanvasElement.prototype.captureStream = function (fps) {
      document.body.dataset.capture = [this.width, this.height, fps].join(',')
      return originalCapture.call(this, fps)
    }
  })
  const download = page.waitForEvent('download')
  await click('导出本集')
  expect(await (await download).failure()).toBeNull()
  await expect(page.locator('body')).toHaveAttribute('data-capture', '960,1708,32')
  await open()
  await expect(upscale).toBeChecked()
  fail = true
  await deflicker.uncheck()
  await apply.click()
  await expect(modal).toContainText('可用显存不足')
  await expect(modal).toContainText('减闪 · 2× 补帧 · 2× 超分')
  await click('撤销画面增强')
  await expect(modal).toContainText('已恢复处理前的视频')
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 540)
  fail = false
  await modal.getByRole('button', { name: '配音与配乐' }).click()
  await modal.getByLabel('配音文本').fill('船还没开！')
  await click('生成配音')
  await expect(modal.getByLabel('口型定位')).toHaveValue('auto')
  await modal.getByLabel('口型模型').selectOption('musetalk')
  await modal.getByLabel('口型定位').selectOption('manual')
  await expect(button('同步口型')).toBeDisabled()
  const picker = button('在首帧点选说话人嘴部')
  await expect(picker).toBeEnabled()
  const box = (await picker.boundingBox())!
  expect(box.width / box.height).toBeCloseTo(9 / 16, 2)
  await picker.click({ position: { x: box.width * 0.65, y: box.height * 0.45 } })
  await modal.getByLabel('嘴部宽度').fill('0.1')
  await expect(picker.locator('span')).toBeVisible()
  const detail = modal.getByLabel('放大嘴部并微调中心')
  await expect(detail).toBeVisible()
  await detail.press('ArrowRight')
  await detail.press('ArrowLeft')
  await picker.locator('..').screenshot({ path: test.info().outputPath('mouth.png') })
  await click('同步口型')
  await expect(modal.getByLabel('口型同步结果')).toHaveJSProperty('muted', false)
  await modal.getByLabel('同屏对比原片').check()
  await expect(modal.getByLabel('口型原片')).toHaveJSProperty('muted', true)
  await modal.getByLabel('口型同步结果').evaluate((video) => {
    ;(video as HTMLVideoElement).currentTime = 0.75
  })
  await expect(modal.getByLabel('口型原片')).toHaveJSProperty('currentTime', 0.75)
  await click('画面增强')
  expect(mouth?.x).toBeCloseTo(0.65, 2)
  expect(mouth?.y).toBeCloseTo(0.45, 2)
  expect(mouth?.width).toBe(0.1)
  await expect(modal).toContainText('从口型同步视频处理')
  await apply.click()
  await expect(modal).toContainText('已应用')
  expect(requests[3].video).toEqual(synced)
  await click('撤销画面增强')
  await expect(modal).toContainText('从口型同步视频处理')
  await apply.click()
  await expect(modal).toContainText('已应用')
  await modal.getByRole('button', { name: '配音与配乐' }).click()
  await click('移除配音')
  await click('画面增强')
  await expect(modal).not.toContainText('已应用')
  await expect(modal).toContainText('从原片处理')
  await page.setViewportSize({ width: 390, height: 740 })
  expect(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBeTruthy()
})

test('口型模型和校准时间随成功结果保存，LatentSync 可复用干净增强底片，失败不覆盖已有同步', async ({
  page,
}) => {
  const available = { ready: true, detail: '就绪' }
  let installed = false
  let fail = false
  const clip = testVideo().video.replace('video/webm', 'video/mp4')
  const calls: Record<string, unknown>[] = []
  const postInputs: string[] = []
  let clean = ''
  await page.route('**/api/sound-status', (r) =>
    r.fulfill({
      json: {
        value: {
          sync: available,
          speech: available,
          music: available,
          postprocess: { ...available, upscale: true, interpolate: true },
          latentsync: installed ? available : { ready: false, detail: '未安装 LatentSync。' },
        },
      },
    }),
  )
  await page.route('**/api/sound', (r) => {
    const data = r.request().postDataJSON()
    if (data.kind === 'speech') return r.fulfill({ json: { value: tone(300) } })
    if (data.kind === 'postprocess') {
      postInputs.push(data.video)
      // The stub keeps the 540px preview distinct from the 96px sync fixture.
      clean = data.video.replace('video/webm', 'video/mp4')
      return r.fulfill({ json: { value: { video: clean, width: 540, height: 960, seconds: 3, fps: 32 } } })
    }
    expect(data.kind).toBe('sync')
    calls.push(data)
    if (fail) return r.fulfill({ status: 400, json: { error: '定位失败' } })
    return r.fulfill({ json: { value: clip } })
  })
  const dialog = page.getByRole('dialog', { name: '后期处理' })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const model = dialog.getByLabel('口型模型')
  const run = dialog.getByRole('button', { name: '同步口型', exact: true })
  const start = dialog.getByLabel('口型开始时间')
  const end = dialog.getByLabel('口型结束时间')
  const offset = dialog.getByLabel('口型偏移')
  const reload = async () => {
    await page.keyboard.press('Escape')
    await expect(page.getByText('已保存', { exact: true })).toBeVisible()
    await page.reload()
    await click('剪辑')
    await click('配音与配乐')
  }
  await page.goto('/')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('视频生成', { exact: true }).selectOption('demo')
  await click('完成')
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 海风\n场1-1 夜 外 渡轮码头\n出场人物：林晚\n林晚：船还没开！')
  for (const name of [
    '进入画布',
    '分析剧本',
    '确认形式',
    '制作分镜',
    '生成第 1 集分镜',
    '编辑分镜',
    '生成本集预演',
    '确认预演',
  ])
    await click(name)
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 540, { timeout: 30000 })
  await click('配音与配乐')
  await dialog.getByLabel('配音文本').fill('还记得吗？')
  await click('生成配音')
  await expect(model).toHaveValue('latentsync')
  await expect(dialog.getByLabel('先超分、补帧，再同步口型')).toBeChecked()
  await expect(run).toBeDisabled()
  await expect(dialog).toContainText('npm run local:latentsync')
  installed = true
  await click('刷新组件')
  await expect(run).toBeEnabled()
  const advanced = dialog.locator('summary').filter({ hasText: '校准时间' })
  await advanced.click()
  await start.fill('0.15')
  await expect(run).toBeDisabled()
  await end.fill('0.12')
  await expect(run).toBeDisabled()
  await end.fill('0.85')
  await offset.fill('301')
  await expect(run).toBeDisabled()
  await offset.fill('-29.5')
  await expect(run).toBeDisabled()
  await offset.fill('80')
  await dialog.getByLabel('口型定位').selectOption('manual')
  await expect(run).toBeDisabled()
  await dialog.getByLabel('在首帧点选说话人嘴部').click()
  await run.click()
  await expect(dialog).toContainText('当前结果 · LatentSync 1.6 · 0.15–0.85 秒 · +80 毫秒')
  expect(calls).toHaveLength(1)
  expect(postInputs).toHaveLength(1)
  expect(calls[0].video).toBe(clean)
  expect(calls[0]).toMatchObject({
    kind: 'sync',
    model: 'latentsync',
    start: 0.15,
    end: 0.85,
    offsetMs: 80,
    mouth: { width: 0.08 },
  })
  await reload()
  await expect(model).toHaveValue('latentsync')
  await expect(dialog.getByLabel('口型定位')).toHaveValue('manual')
  await advanced.click()
  await expect(start).toHaveValue('0.15')
  await expect(end).toHaveValue('0.85')
  await expect(offset).toHaveValue('80')
  await model.selectOption('musetalk')
  await offset.fill('-80')
  fail = true
  await run.click()
  await expect(dialog).toContainText('定位失败')
  expect(calls[1]).toMatchObject({ offsetMs: -80, start: 0.15, end: 0.85 })
  expect(calls[1]).not.toHaveProperty('model')
  await expect(dialog).toContainText('当前结果 · LatentSync 1.6')
  await reload()
  await expect(model).toHaveValue('latentsync')
  await model.selectOption('musetalk')
  await dialog.getByLabel('口型定位').selectOption('auto')
  await advanced.click()
  await click('重置时间')
  fail = false
  await run.click()
  await expect(dialog).toContainText('当前结果 · MuseTalk 1.5 · 全镜')
  expect(Object.keys(calls[2]).sort()).toEqual(['audio', 'kind', 'video'])
  await click('恢复原镜头')
  await reload()
  await expect(dialog.getByLabel('口型同步结果')).toHaveCount(0)
  await expect(model).toHaveValue('latentsync')
  const sound = () => dialog.getByRole('button', { name: '配音与配乐' }).click()
  await click('画面增强')
  await dialog.getByLabel('2× 超分辨率').check()
  await dialog.getByLabel('2× 补帧').check()
  await click('处理本镜')
  await expect(dialog).toContainText('已应用')
  await sound()
  const afterPost = dialog.getByLabel('在增强片上同步')
  await expect(afterPost).toBeChecked()
  await run.click()
  await expect(dialog).toContainText('已在增强片上同步')
  expect(calls[3].video).toEqual(clean)
  await reload()
  await expect(afterPost).toBeChecked()
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 96)
  await dialog.getByLabel('同屏对比增强底片').check()
  await expect(dialog.getByLabel('口型原片')).toHaveJSProperty('videoWidth', 540)
  await expect(dialog.getByLabel('口型同步结果')).toHaveJSProperty('videoWidth', 96)
  await run.click()
  await expect(dialog).toContainText('LatentSync 1.6 已完成')
  expect(calls[4].video).toEqual(clean)
  expect(postInputs).toHaveLength(2)
  await click('恢复增强底片')
  await expect(page.locator('.pr-player video')).toHaveJSProperty('videoWidth', 540)
  await expect(afterPost).toBeChecked()
  await run.click()
  await expect(dialog).toContainText('已在增强片上同步')
  await click('生成配音')
  await expect(dialog.getByLabel('口型同步结果')).toHaveCount(0)
  await expect(afterPost).toBeChecked()
  await run.click()
  await expect(dialog).toContainText('已在增强片上同步')
  await click('画面增强')
  await expect(dialog).toContainText('会清除基于当前增强画面的口型')
  await click('处理本镜')
  await expect(dialog).toContainText('画面增强已更新，请重新同步口型')
  expect(postInputs[1]).toEqual(postInputs[0])
  await sound()
  await expect(dialog.getByLabel('口型同步结果')).toHaveCount(0)
  await expect(afterPost).toBeChecked()
})

test('多人自动确认发言人，依次增强与分段同步，保留旁白并保存导演复核', async ({ page }) => {
  test.setTimeout(100000)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const faces = [
    { x: 0.3, y: 0.5, width: 0.03 },
    { x: 0.7, y: 0.42, width: 0.06 },
  ]
  const events: string[] = []
  const ready = { ready: true, detail: '就绪' }
  const clip = testVideo().video.replace('video/webm', 'video/mp4')
  let skip = false
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname
    const data = r.request().postDataJSON()
    const respond = (value: unknown) => r.fulfill({ json: { value } })
    if (path === '/api/status')
      return respond({ providers: { codex: { ...ready, cli: true } }, keys: {}, models: {} })
    if (path === '/api/sound-status')
      return respond({
        speech: ready,
        latentsync: { ...ready, segmented: true },
        sync: ready,
        postprocess: { ...ready, upscale: true, interpolate: true },
      })
    if (path === '/api/face-match') {
      expect(data.names).toEqual(['林夏', '陈屿'])
      events.push('detect')
      return respond({ faces, matches: [] })
    }
    if (path === '/api/text') {
      expect(data.provider).toBe('codex')
      expect(data.directorReview).toBe(true)
      expect(data.refs[0].data).toMatch(/^data:image\/jpeg/)
      expect(JSON.stringify(data)).not.toContain('data:audio')
      if (data.prompt.includes('执行说话人定位')) {
        events.push('casting')
        return respond(
          JSON.stringify({
            matches: skip
              ? []
              : [
                  { name: '陈屿', face: 1, reason: '左侧蓝衣' },
                  { name: '林夏', face: 2, reason: '右侧白衣' },
                ],
          }),
        )
      }
      events.push('review')
      expect(data.prompt).toContain('执行成片与后期审查')
      return respond(
        JSON.stringify({
          number: 1,
          expression: '眼神连贯',
          speech: '用词口语化',
          lips: '听众静听',
          sound: '未配环境音',
          continuity: '同景',
          issues: [],
        }),
      )
    }
    if (path !== '/api/sound') return r.abort()
    events.push(data.kind === 'speech' ? data.voice : data.kind)
    if (data.kind === 'speech') return respond(tone(325))
    if (data.kind === 'postprocess') {
      expect(data).toMatchObject({ upscale: true, interpolate: true })
      return respond({ video: clip, width: 960, height: 1708, seconds: 5, fps: 32 })
    }
    expect(data.video).toBe(clip)
    expect(data.model).toBe('latentsync')
    expect(data.segments).toHaveLength(2)
    expect(data.segments[0]).toEqual({ mouth: faces[1], start: 0, end: 1 })
    expect(data.segments[1].mouth).toEqual(faces[0])
    expect(data.segments[1].start).toBeGreaterThanOrEqual(2)
    return respond(clip)
  })
  await page.goto('/')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('视频生成', { exact: true }).selectOption('demo')
  for (const name of ['完成', '上传剧本', '粘贴文本']) await click(name)
  await page.getByLabel('剧本原文').fill('第 1 集 初雪\n场1-1 日 外 站台\n出场人物：林夏、陈屿\n林夏：再见。')
  for (const name of [
    '进入画布',
    '分析剧本',
    '确认形式',
    '制作分镜',
    '生成第 1 集分镜',
    '编辑分镜',
    '生成本集预演',
    '确认预演',
  ])
    await click(name)
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 540, { timeout: 30000 })
  await click('助手分工')
  await page.getByLabel('分镜导演', { exact: true }).selectOption('codex')
  await click('完成')
  await click('配音与配乐')
  await click('多人分段')
  const modal = page.getByRole('dialog', { name: '后期处理' })
  await modal.getByLabel('分段对白').fill('林夏：再见。\n旁白：三年后。\n陈屿：好久不见。')
  await modal.getByLabel('陈屿的音色').selectOption('Dylan')
  await modal.getByLabel('旁白的音色').selectOption('Ryan')
  await click('生成分段配音')
  await click('同步口型')
  await expect(modal).toContainText('LatentSync 1.6 已完成', { timeout: 20000 })
  expect(events).toEqual(['Serena', 'Ryan', 'Dylan', 'detect', 'casting', 'postprocess', 'sync', 'review'])
  await expect(modal).toContainText('分段同步 · 2 段')
  await modal.locator('.shot-audit summary').click()
  await expect(modal).toContainText('听众静听')
  await page.keyboard.press('Escape')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('剪辑')
  await click('配音与配乐')
  await expect(modal.getByLabel('陈屿的音色')).toHaveValue('Dylan')
  await expect(modal).toContainText('右侧白衣')
  skip = true
  await click('同步口型')
  await expect(modal).toContainText('已跳过口型')
  await expect(modal.getByLabel('口型同步结果')).toBeVisible()
  expect(events.slice(8)).toEqual(['detect', 'casting'])
  await modal.getByLabel('陈屿的音色').selectOption('Aiden')
  await expect(modal.getByRole('button', { name: '同步口型', exact: true })).toBeDisabled()
})

test('未安装模型也可补齐多镜环境音，独立调节、移除并检测已过期音轨', async ({ page }) => {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.route('**/api/**', async (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/api/status') return r.fulfill({ json: { value: { providers: {}, keys: {}, models: {} } } })
    if (path === '/api/sound-status') return r.fulfill({ json: { value: {} } })
    return r.abort()
  })
  await page.goto('/')
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 送别\n场1-1 夜 外 渡轮码头\n出场人物：林晚\n△ 林晚走向码头。\n△ 林晚挥手告别。')
  for (const name of [
    '进入画布',
    '分析剧本',
    '确认形式',
    '制作分镜',
    '生成第 1 集分镜',
    '编辑分镜',
    '配音与配乐',
  ])
    await click(name)
  await expect(page.getByText(/本镜方案/)).toContainText('脚步')
  await click('补齐本集环境音 · 2 镜')
  await expect(page.getByLabel('试听环境音')).toBeVisible()
  await page.getByLabel('环境音量').fill('0.25')
  await page.keyboard.press('Escape')
  await page.locator('.pr-strip button').nth(1).click()
  await click('配音与配乐')
  await expect(page.getByLabel('环境音量')).toHaveValue('1')
  await click('移除环境音')
  await expect(page.getByLabel('试听环境音')).toHaveCount(0)
  await click('补齐本集环境音 · 1 镜')
  await expect(page.getByLabel('试听环境音')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('.pr-strip button').first().click()
  await click('编辑镜头')
  await page.getByRole('dialog').locator('textarea').first().fill('林晚放下瓷杯。')
  await click('保存镜头')
  await expect(page.getByText(/环境音已过期/)).toBeVisible()
  await click('配音与配乐')
  await expect(page.getByLabel('环境音量')).toHaveValue('0.25')
  await click('重做本镜环境音')
  await expect(page.getByText(/旧环境音仅供试听/)).toHaveCount(0)
  await expect(page.getByLabel('环境音量')).toHaveValue('0.25')
})
