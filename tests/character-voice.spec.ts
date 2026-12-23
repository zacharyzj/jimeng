import { expect, test } from '@playwright/test'

// A generated stereo test signal, no personal recording or GPU required.
function stereo(seconds: number) {
  const rate = 48000
  const bytes = rate * seconds * 4
  const wav = Buffer.alloc(44 + bytes)
  wav.write('RIFF')
  wav.writeUInt32LE(bytes + 36, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 4, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(bytes, 40)
  for (let i = 0; i < bytes / 4; i++) wav.writeInt16LE(Math.round(5200 * Math.sin(i * 0.055)), 44 + i * 4)
  return wav
}

test('资产页跨造型绑定和试听，参考音需授权，可离线保存、重启载入及解绑', async ({ page }) => {
  const blocked: string[] = []
  await page.route(/\/api\/(text|image|video|sound)$/, (route) => {
    blocked.push(route.request().url())
    return route.abort()
  })
  await page.route('**/api/sound-status', (route) =>
    route.fulfill({ json: { value: { speech: { ready: true }, clone: { ready: false } } } }),
  )
  await page.route('**/voices/*.wav', (route) => route.fulfill({ body: stereo(1), contentType: 'audio/wav' }))
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await button('上传剧本').click()
  await button('粘贴文本').click()
  await page
    .getByLabel('剧本原文')
    .fill(
      '第 1 集 海风\n场1-1 夜 外 海滩\n出场人物：林晚（黄色雨衣）、江河\n△ 林晚望向海边。\n场1-2 日 内 书房\n出场人物：林晚（白色衬衣）\n△ 林晚翻开信纸。',
    )
  await button('进入画布').click()
  await button('分析剧本').click()
  await button('确认形式').click()
  await expect(button('林晚 · 绑定音色')).toHaveCount(2)
  await button('林晚 · 绑定音色').first().click()
  const modal = page.getByRole('dialog', { name: '角色音色' })
  const choice = modal.getByLabel('选择音色', { exact: true })
  await expect(choice.locator('option')).toHaveCount(45)
  await modal.getByLabel('音色来源').selectOption('Kokoro')
  await modal.getByLabel('音色语言').selectOption('中文')
  await modal.getByLabel('音色性别').selectOption('男声')
  await expect(choice.locator('option')).toHaveCount(4)
  await modal.getByLabel('搜索音色').fill('云健')
  await expect(modal.getByLabel('试听预置音色')).toHaveAttribute('src', '/voices/kokoro-49.wav')
  await expect(modal).toContainText('npm run local:kokoro')
  await modal.getByLabel('音色语言').selectOption('英文')
  await expect(modal.getByText('没有符合条件的音色。')).toBeVisible()
  await button('清空筛选').click()
  await modal.getByLabel('音色来源').selectOption('千问')
  await expect(choice.locator('option')).toHaveCount(9)
  await choice.selectOption('Serena')
  await expect(modal.getByLabel('试听预置音色')).toHaveAttribute('src', '/voices/Serena.wav')
  await modal.getByRole('button', { name: '绑定音色', exact: true }).click()
  await expect(button('林晚 · 苏瑶 · 温柔女声')).toHaveCount(2)
  await expect(button('江河 · 绑定音色')).toHaveCount(1)
  await button('角色音色').click()
  await modal.getByLabel('选择角色音色的角色').selectOption('林晚')
  await button('本机参考音').click()
  await expect(modal).toContainText('npm run local:speech -- setup --part clone')
  const upload = (seconds: number) =>
    modal.getByLabel('上传参考音频').setInputFiles({
      name: 'my-voice.wav',
      mimeType: 'audio/wav',
      buffer: stereo(seconds),
    })
  await upload(2)
  await expect(modal.getByRole('alert')).toContainText('3 至 20 秒')
  await upload(4)
  await expect(modal.getByLabel('试听参考音频')).toHaveAttribute('src', /^blob:/)
  await expect(button('更新音色')).toBeDisabled()
  await modal.getByLabel('录音原文').fill('测试内容')
  await modal.getByLabel('录音语言').selectOption('中文')
  await modal.getByLabel('录音性别').selectOption('女声')
  await modal.getByRole('checkbox').check()
  await button('更新音色').click()
  await expect(button('林晚 · 本机参考音')).toHaveCount(2)
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await button('制作资产库').click()
  await button('林晚 · 本机参考音').last().click()
  await expect(modal.getByLabel('录音原文')).toHaveValue('测试内容')
  const wav = await modal.getByLabel('试听参考音频').evaluate(async (el) => {
    const audio = el as HTMLAudioElement
    const data = new DataView(await (await fetch(audio.src)).arrayBuffer())
    return [data.getUint32(24, true), data.getUint16(22, true), data.byteLength]
  })
  expect(wav).toEqual([24000, 1, 44 + 24000 * 4 * 2])
  await modal.getByLabel('选择角色音色的角色').selectOption('江河')
  await modal.getByLabel('音色来源').selectOption('本机上传')
  await modal.getByLabel('音色语言').selectOption('中文')
  await modal.getByLabel('音色性别').selectOption('女声')
  await expect(choice.locator('option')).toHaveCount(1)
  await expect(modal.getByRole('button', { name: '绑定音色', exact: true })).toBeDisabled()
  await modal.getByLabel('选择角色音色的角色').selectOption('林晚')
  await page.setViewportSize({ width: 390, height: 790 })
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  page.once('dialog', (d) => d.accept())
  await button('解除绑定').click()
  await expect(button('林晚 · 绑定音色')).toHaveCount(2)
  expect(blocked).toEqual([])
})

test('角色绑定的中文 Kokoro 自动用于分镜配音，提交实际音色并在重载后保留音轨', async ({ page }) => {
  const calls: unknown[] = []
  const wav = stereo(1)
  await page.route('**/api/sound-status', (route) =>
    route.fulfill({
      json: { value: { speech: { ready: false }, kokoro: { ready: true, detail: 'Kokoro 已就绪' } } },
    }),
  )
  await page.route('**/api/sound', (route) => {
    calls.push(route.request().postDataJSON())
    return route.fulfill({ json: { value: 'data:audio/wav;base64,' + wav.toString('base64') } })
  })
  await page.route('**/voices/*.wav', (route) => route.fulfill({ body: wav, contentType: 'audio/wav' }))
  await page.route(/\/api\/(text|image|video)$/, (route) => route.abort())
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await page.goto('/')
  await click('上传剧本')
  await click('粘贴文本')
  await page
    .getByLabel('剧本原文')
    .fill('第 1 集 海风\n场1-1 夜 外 渡轮码头\n出场人物：林晚（黄色雨衣）\n林晚：船还没开！')
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('林晚 · 绑定音色')
  await page.getByLabel('音色语言').selectOption('中文')
  await page.getByLabel('音色来源').selectOption('Kokoro')
  await page.getByLabel('选择音色', { exact: true }).selectOption('kokoro:47')
  await click('绑定音色')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('配音与配乐')
  const selected = page.getByLabel('配音音色')
  await expect(selected).toHaveValue('cast:林晚')
  await expect(selected.locator('option:checked')).toContainText('晓晓')
  await page.getByLabel('配音文本').fill('船还没开！')
  await click('生成配音')
  const track = page.getByRole('link', { name: '下载配音' })
  await expect(track).toBeVisible()
  expect(calls).toEqual([{ kind: 'speech', text: '船还没开！', voice: 'kokoro:47' }])
  await page.keyboard.press('Escape')
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await click('配音与配乐')
  await expect(selected).toHaveValue('cast:林晚')
  await expect(selected.locator('option:checked')).toContainText('晓晓')
  await expect(track).toHaveAttribute('href', /^blob:/)
  expect(
    await track.evaluate(async (el) => (await (await fetch((el as HTMLAnchorElement).href)).blob()).size),
  ).toBe(wav.length)
  expect(calls).toHaveLength(1)
})
