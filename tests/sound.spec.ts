import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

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
      expect(data.video).toMatch(/^data:video\/webm/)
      expect(data.audio).toMatch(/^data:audio\/wav/)
      return r.fulfill({ status: 400, json: { error: '未检测到正脸' } })
    }
    return r.fulfill({ json: { value: tone(data.kind === 'speech' ? 440 : 330) } })
  })
  await page.goto('/')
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
  await click('生成本集视频')
  await click('确认生成')
  await expect(page.locator('video')).toHaveJSProperty('videoWidth', 540, { timeout: 30000 })
  await click('配音与配乐')
  await page.getByLabel('配音文本').fill('船还没开！')
  await click('生成配音')
  await expect(page.getByText('下载配音', { exact: true })).toBeVisible()
  await click('同步口型')
  await expect(page.getByText('未检测到正脸')).toBeVisible()
  await page.getByLabel('配音类型').selectOption('narration')
  await expect(page.getByRole('button', { name: '同步口型' })).toBeDisabled()
  await click('生成配音')
  await click('生成音乐')
  await expect(page.getByText('下载音乐', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  await page.reload()
  await click('剪辑')
  await expect(page.locator('video')).toHaveJSProperty('muted', true)
  await click('配音与配乐')
  await expect(page.getByLabel('配音类型')).toHaveValue('narration')
  await expect(page.locator('audio')).toHaveCount(2)
  await page.keyboard.press('Escape')
  const download = page.waitForEvent('download', { timeout: 40000 })
  await click('导出本集')
  const file = await readFile(await (await download).path())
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
