import { test, expect } from '@playwright/test'
import { testVideo } from './videoFixture.ts'
import { checkedSoundInput } from '../server/wan-input.ts'
import { wanSoundModel } from '../src/media.ts'
import type { SoundInput } from '../server/wan-input.ts'

test('S2V 分镜保存配音、语气、骨骼和接续偏好，后镜使用前镜视频序列', async ({ page }) => {
  test.setTimeout(90000)
  page.setDefaultTimeout(12000)
  const model = wanSoundModel.id
  const status = {
    providers: { codex: { ready: false }, deepseek: { ready: false }, gemini: { ready: false } },
    keys: {},
    models: {},
    media: {
      comfyui: {
        ready: true,
        port: 8000,
        detail: '本机',
        videos: { [model]: { ready: true, wanDeltas: true, port: 8000, detail: 'S2V 可用' } },
        images: { 'flux-2-klein-4b': { ready: true, detail: '首帧可用' } },
      },
    },
  }
  const { frame, video } = testVideo()
  const clips: { model: string; seconds: number; refs: unknown[]; s2v: SoundInput }[] = []
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/api/status') return r.fulfill({ json: { value: status } })
    if (path === '/api/image') return r.fulfill({ json: { value: frame } })
    if (path === '/api/video') {
      clips.push(r.request().postDataJSON())
      return r.fulfill({ json: { value: video } })
    }
    return r.abort()
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  const saved = page.getByText('已保存', { exact: true })
  const shots = page.locator('.pr-strip button')
  await page.goto('/')
  await button('本地工作区').waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await field('剧本原文').fill(
    '第 1 集 离岸\n场1-1 日 外 码头\n出场人物：林晚（雨衣）\n△ 林晚走向码头。\n△ 林晚挥手告别。',
  )
  await page.getByTitle('生成设置').click()
  await field('视频生成模型').selectOption(model)
  await click('完成')
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await expect(shots).toHaveCount(2)
  await click('编辑镜头')
  await field('预期效果与衔接').fill('目光停在船头，接挥手近景。')
  await field('语气、重音与停顿').fill('惊慌，先重后轻。')
  await page.getByRole('combobox', { name: '音调', exact: true }).selectOption('先扬后落')
  await click('保存镜头')
  await click('音频与骨骼控制')
  const modal = page.getByRole('dialog', { name: '音频与骨骼控制' })
  await modal.locator('input[accept^="audio"]').setInputFiles('public/voices/kokoro-52.wav')
  await expect(button('撤销导入')).toBeVisible()
  const frames = [0, 0.1, 0].map((t) => ({
    people: [
      {
        pose_keypoints_2d: Array.from({ length: 18 }, (_, i) => [
          0.4 + t + (i % 2) * 0.2,
          0.2 + 0.035 * i,
          1,
        ]).flat(),
      },
    ],
  }))
  await modal.locator('input[accept^=".json"]').setInputFiles({
    name: 'arms.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ frames })),
  })
  await expect(button('移除骨骼')).toBeVisible()
  const reducePose = modal.getByLabel('隐藏眼耳关键点与连线')
  const pose = modal.getByAltText('骨骼时序预览')
  const original = await pose.getAttribute('src')
  await reducePose.click()
  await expect(reducePose).toBeChecked()
  await expect(pose).not.toHaveAttribute('src', original!)
  await modal.getByLabel('语音变化').selectOption('1')
  await modal.getByLabel('骨骼权重').selectOption('0.75')
  await click('应用并使用上传的对白')
  await shots.nth(1).click()
  await click('音频与骨骼控制')
  await modal.getByLabel('前镜动作').selectOption('auto')
  await modal.getByLabel('接续长度').selectOption('5')
  await click('应用控制')
  await expect(saved).toBeVisible()
  await page.reload()
  await click('分镜')
  await click('编辑分镜')
  await shots.first().click()
  await expect(page.getByText('目光停在船头，接挥手近景。')).toBeVisible()
  await expect(page.getByText('惊慌，先重后轻。 · 先扬后落')).toBeVisible()
  await click('音频与骨骼控制')
  await expect(button('移除骨骼')).toBeVisible()
  await expect(modal.getByLabel('语音变化')).toHaveValue('1')
  await expect(reducePose).toBeChecked()
  await click('取消')
  await click('生成本集视频')
  const confirmation = page.getByRole('dialog', { name: '确认生成视频' })
  await expect(confirmation).toContainText('语音驱动 1 镜')
  await confirmation.getByRole('button', { name: '确认生成', exact: true }).click()
  await expect.poll(() => clips.length, { timeout: 45000 }).toBe(2)
  await expect(button('停止')).toHaveCount(0, { timeout: 20000 })
  for (const c of clips) {
    expect(c.model).toBe(model)
    expect(c.refs).toHaveLength(1)
    checkedSoundInput(c.s2v, c.seconds)
  }
  expect(clips[0].s2v).toMatchObject({ speechStrength: 1, poseStrength: 0.75 })
  expect(clips[0].s2v.speech).toBeTruthy()
  expect(clips[0].s2v.pose).toBeTruthy()
  expect(clips[0].s2v.motion).toBeUndefined()
  expect(clips[1].s2v.speech).toBeUndefined()
  expect(clips[1].s2v.motion).toBeTruthy()
  const sequence = Buffer.from(clips[1].s2v.motion!, 'base64')
  const offset = sequence.indexOf('acTL')
  expect(offset).toBeGreaterThan(0)
  expect(sequence.readUInt32BE(offset + 4)).toBe(5)
})
