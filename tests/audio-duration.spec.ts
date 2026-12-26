import { expect, test } from '@playwright/test'

// Build a tiny valid 4-second 16-bit mono WAV buffer at 8 kHz with 120 BPM kicks.
function makeTestWav(seconds = 4, sampleRate = 8000) {
  const numSamples = seconds * sampleRate
  const buffer = Buffer.alloc(44 + numSamples * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + numSamples * 2, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(numSamples * 2, 40)
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate
    const phase = t % 0.5
    const amp = 0.8 * Math.exp(-phase * 25) * Math.sin(2 * Math.PI * 110 * phase)
    buffer.writeInt16LE(Math.round(amp * 32767), 44 + i * 2)
  }
  return buffer
}

test('生成设置支持设置每集目标时长并带入项目画布与分镜目标对照', async ({ page }) => {
  await page.route('**/api/status', (route) =>
    route.fulfill({ json: { value: { providers: {}, models: {}, keys: {} } } }),
  )
  await page.goto('/')
  await page.getByTitle('生成设置').click()
  await page.getByLabel('集数', { exact: true }).fill('10')
  await page.getByLabel('每集目标时长').fill('3')
  await expect(page.getByRole('dialog')).toContainText('每集约 180 秒')
  await page.getByRole('button', { name: '完成', exact: true }).click()
  await expect(page.getByTitle('生成设置')).toContainText('10 集 · 每集 3 分钟')

  await page.getByLabel('创作构想').fill('《失物招领处：第 404 号柜》雨夜地铁失物奇谈。')
  await page.getByRole('button', { name: '生成大纲', exact: true }).click()
  await expect(page.locator('.caption')).toContainText('每集约 3 分钟')
  await expect(page.getByLabel('每集目标时长')).toHaveValue('3')
})

test('音频成片工作流可上传音频与 LRC 歌词，解析节拍并走通剧本、资产与踩点分镜', async ({ page }) => {
  await page.route('**/api/status', (route) =>
    route.fulfill({ json: { value: { providers: {}, models: {}, keys: {} } } }),
  )
  await page.goto('/')
  await page.getByRole('button', { name: '音频成片', exact: true }).click()
  await page.locator('.composer input[type=file]').first().setInputFiles({
    name: 'night-pulse.wav',
    mimeType: 'audio/wav',
    buffer: makeTestWav(8),
  })
  await expect(page.locator('.audio-summary')).toContainText('night-pulse.wav')
  await expect(page.locator('.audio-summary')).toContainText('BPM')
  await page.getByLabel('歌词内容').fill('[00:01.00] 霓虹落进雨里\n[00:04.50] 踩着重拍奔跑')
  await expect(page.locator('.audio-summary')).toContainText('2 句时间轴歌词')
  await page.getByLabel('音频剧情方向').fill('《霓虹脉冲》雨夜追逐与重拍转场')
  await page.getByRole('button', { name: '生成音频剧本', exact: true }).click()

  await expect(page.locator('.audio-script-bar')).toContainText('night-pulse.wav')
  await page.getByRole('button', { name: '生成第 1 集正文', exact: true }).click()
  await expect(page.getByRole('button', { name: '分析剧本', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '分析剧本', exact: true }).click()
  await page.getByRole('button', { name: '确认形式', exact: true }).click()
  await expect(page.getByRole('button', { name: '制作分镜', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '制作分镜', exact: true }).click()
  await page.getByRole('button', { name: '生成第 1 集分镜', exact: true }).click()
  await expect(page.getByRole('button', { name: '编辑分镜', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '编辑分镜', exact: true }).click()
  await expect(page.getByText('转场与踩点')).toBeVisible()
  await expect(page.getByText(/音频对齐 · 0:00–/)).toBeVisible()
})
