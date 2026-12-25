import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { wav } from '../src/voiceTurns.ts'

const director = { provider: 'codex', model: 'director-pro', effort: 'high' }
const acting = '年近六旬的老嬷嬷，嗓音偏低、略沙哑，沉稳有威严'
const instructions = ['第一句脱口而出，气息短促。', '刻意压低声音，放慢速度，尾音收住。']

// Existing mono fixtures. The short sample measures 2.36s after outer silence
// removal; the long one is 3.08s. Two short readings fit H3, two long ones do not.
function sample(id: number) {
  return 'data:audio/wav;base64,' + readFileSync('public/voices/kokoro-' + id + '.wav').toString('base64')
}
const short = sample(52)
const long = sample(45)

async function studio(page: Page, script: string, design = false) {
  const prompts: { provider: string; model: string; effort: string; refs: unknown[]; prompt: string }[] = []
  const speech: { kind: string; text: string; voice: string; instruct: string; design?: string }[] = []
  const unexpected: string[] = []
  let overrun = false
  const available = { ready: true, detail: '本机已就绪' }
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const reply = (value: unknown) => route.fulfill({ json: { value } })
    if (path === '/api/status')
      return reply({
        providers: { codex: { ready: true, cli: true } },
        catalog: { codex: [{ id: director.model, label: 'Director Pro', efforts: ['low', 'high'] }] },
        keys: {},
        models: {},
        media: { comfyui: { ...available, port: 8188, model: 'wan2.2-ti2v-5b' } },
      })
    if (path === '/api/sound-status')
      return reply({ speech: { ready: false }, instructed: available, design: available })
    if (path === '/api/text') {
      const body = request.postDataJSON()
      prompts.push(body)
      const { lines } = JSON.parse(body.prompt.split('\n').at(-1))
      return reply(
        JSON.stringify({
          ...(body.prompt.includes('连续录制') && { instruct: '先厉声喝止，再压低声音。' }),
          lines: lines.map(({ id }: { id: number }) => ({ id, instruct: instructions[id - 1] })),
        }),
      )
    }
    if (path === '/api/sound' && request.postDataJSON().kind === 'speech') {
      const body = request.postDataJSON()
      speech.push(body)
      if (body.text === '莫急！\n等等。') {
        const samples = new Int16Array(72000)
        samples.fill(2500, 0, 30000)
        samples.fill(-1800, 40000)
        return reply(
          'data:audio/wav;base64,' + Buffer.from(await wav(samples).arrayBuffer()).toString('base64'),
        )
      }
      return reply(overrun && ['站住！', '别出声。'].includes(body.text) ? long : short)
    }
    unexpected.push(path)
    return route.abort()
  })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const field = (name: string) => page.getByLabel(name, { exact: true })
  await page.goto('/')
  await button('本地工作区').waitFor()
  await click('上传剧本')
  await click('粘贴文本')
  await field('剧本原文').fill('第 1 集 旧影\n场1-1 夜 外 宫道\n出场人物：周掌印（青衣）\n' + script)
  await click('进入画布')
  await click('分析剧本')
  await click('确认形式')
  await click('周掌印 · 绑定音色')
  await field('选择音色').selectOption('Serena')
  await field('声线设定').fill(acting)
  if (design) await field('用千问 VoiceDesign 按描述设计音色').check()
  await click('绑定音色')
  await click('制作分镜')
  await click('生成第 1 集分镜')
  await click('编辑分镜')
  await click('助手分工')
  await field('分镜导演').selectOption(director.provider)
  await field('分镜导演模型').selectOption(director.model)
  await field('分镜导演思考强度').selectOption(director.effort)
  await field('视频生成').selectOption('comfyui')
  await click('完成')
  const strip = page.locator('.pr-strip button')
  const panel = page.getByRole('dialog', { name: '后期处理' })
  async function open(i: number) {
    await strip.nth(i).click()
    await click('配音与配乐')
    await expect(field('千问 1.7B 语气指令')).toBeChecked()
    await expect(field('先配音，再按自然语速调整镜头时长')).toBeChecked()
  }
  async function reload(i: number) {
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(page.getByText('已保存', { exact: true })).toBeVisible()
    await page.reload()
    await click('分镜')
    await click('编辑分镜')
    await open(i)
  }
  return {
    prompts,
    speech,
    unexpected,
    click,
    button,
    field,
    strip,
    panel,
    open,
    reload,
    setOverrun: (value: boolean) => {
      overrun = value
    },
  }
}

test('新镜头逐句请导演指导千问，录音决定时长，保存后重进可继续使用', async ({ page }) => {
  const s = await studio(page, '周掌印：你不要命了！跟我走。')
  await expect(s.strip.first()).toContainText('3s')
  await s.open(0)
  await expect(s.field('配音音色')).toHaveValue('cast:周掌印')
  await s.field('同角色连续录制，按分镜拆分').uncheck()
  await s.click('生成配音')
  const summary = s.panel.locator('summary').filter({ hasText: '逐句表演与节奏' })
  await expect(summary).toContainText('录音 4.87 秒 · 镜头 5 秒')
  await expect(s.strip.first()).toContainText('5s')
  expect(s.prompts).toHaveLength(1)
  expect(s.prompts[0]).toMatchObject({ ...director, refs: [] })
  const input = JSON.parse(s.prompts[0].prompt.split('\n').at(-1)!)
  expect(input.lines).toMatchObject([
    { id: 1, name: '周掌印', text: '你不要命了！', acting, offscreen: false },
    { id: 2, name: '周掌印', text: '跟我走。', acting, offscreen: false },
  ])
  expect(s.speech).toEqual(
    ['你不要命了！', '跟我走。'].map((text, i) => ({
      kind: 'speech',
      voice: 'Serena',
      text,
      instruct: acting + '。' + instructions[i],
    })),
  )
  await s.reload(0)
  await expect(summary).toContainText('镜头 5 秒')
  await summary.click()
  for (const line of s.speech) await expect(s.panel).toContainText(line.instruct)
  await expect(s.button('应用到现有配音')).toBeEnabled()
  const audio = await s.panel.getByRole('link', { name: '下载配音' }).evaluate(async (a) => {
    const view = new DataView(await (await fetch((a as HTMLAnchorElement).href)).arrayBuffer())
    return [view.getUint32(24, true), view.getUint32(40, true)]
  })
  expect(audio).toEqual([24000, 5 * 24000 * 2])
  expect(s.speech).toHaveLength(2)
  expect(s.unexpected).toEqual([])
})

test('VoiceDesign 本集预配音逐镜保存，超长时停在失败镜并可从该镜继续', async ({ page }) => {
  const s = await studio(page, '周掌印：你不要命了！跟我走。\n△ 周掌印回头。\n周掌印：站住！别出声。', true)
  await expect(s.strip).toHaveCount(3)
  await s.open(0)
  s.setOverrun(true)
  await s.field('同角色连续录制，按分镜拆分').uncheck()
  await s.click('本集先配音并调整时长 · 2 镜')
  await expect(s.panel).toContainText(/镜头 3.*未截断或加速录音.*已保存 1 镜/)
  await expect(s.strip.first()).toContainText('5s')
  await expect(s.strip.last()).toContainText('3s')
  expect(s.speech.map((line) => line.text)).toEqual(['你不要命了！', '跟我走。', '站住！', '别出声。'])
  expect(s.speech.every((line) => line.design === acting)).toBe(true)
  await s.reload(0)
  await expect(s.field('分段对白')).toHaveValue('周掌印：你不要命了！跟我走。')
  await expect(s.panel.locator('.snd-lines b')).toHaveCount(1)
  await expect(s.button('应用到现有配音')).toBeEnabled()
  s.setOverrun(false)
  await s.field('同角色连续录制，按分镜拆分').uncheck()
  await s.click('本集先配音并调整时长 · 1 镜')
  await expect(s.panel).toContainText('已完成本集 1 个镜头')
  await s.reload(2)
  await expect(s.strip.last()).toContainText('5s')
  await expect(s.button('应用到现有配音')).toBeEnabled()
  await expect(s.panel.getByRole('button', { name: /本集先配音/ })).toHaveCount(0)
  expect(s.speech.slice(4).map((l) => l.text)).toEqual(['站住！', '别出声。'])
  expect(s.unexpected).toEqual([])
})

test('同一角色跨镜只合成一次，录音的两个不同片段分别保存并可重新打开', async ({ page }) => {
  const s = await studio(page, '周掌印：莫急！\n△ 周掌印回头。\n周掌印：等等。', true)
  await s.open(0)
  await expect(s.field('同角色连续录制，按分镜拆分')).toBeChecked()
  await s.click('本集先配音并调整时长 · 2 镜')
  await expect(s.panel).toContainText('已完成本集 2 个镜头')
  expect(s.prompts).toHaveLength(1)
  expect(s.speech).toHaveLength(1)
  expect(s.speech[0]).toMatchObject({ text: '莫急！\n等等。', design: acting })
  for (const note of instructions)
    expect(s.speech[0].instruct).toContain(note.replace(/。$/, ''))
  await expect(s.field('分段对白')).toHaveValue('周掌印：莫急！')
  await expect(s.button('应用到现有配音')).toBeEnabled()
  const direction = s.panel.locator('summary').filter({ hasText: '逐句表演与节奏' })
  for (const i of [0, 1]) {
    await s.reload(i * 2)
    await direction.click()
    await expect(s.panel).toContainText('连续录制 · ' + (i + 1) + '/2')
    await expect(s.panel).toContainText('停顿切分')
    await expect(s.panel).toContainText(instructions[i])
    const sample = await s.panel.getByRole('link', { name: '下载配音' }).evaluate(async (a) => {
      const pcm = new Int16Array(await (await fetch((a as HTMLAnchorElement).href)).arrayBuffer(), 44)
      return pcm.find((v) => !!v)
    })
    expect(sample).toBe(i === 0 ? 2500 : -1800)
  }
  expect(s.speech).toHaveLength(1)
  expect(s.unexpected).toEqual([])
})
