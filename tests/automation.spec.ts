import { test, expect, type Route } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { stat, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

type Config = { command: string; args: string[]; env: { MUXU_AUTOMATION_DIR: string } }
async function connect(config: Config) {
  expect(config.env.MUXU_AUTOMATION_DIR).toBe(resolve('.local/automation-playwright'))
  const proc = spawn(config.command, config.args, {
    env: { ...process.env, ...config.env },
    windowsHide: true,
    stdio: 'pipe',
  })
  const stream = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
  const send = (data: object) => proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
  let seq = 0
  async function request(method: string, params: object) {
    const id = ++seq
    send({ id, method, params })
    const line = await stream.next()
    if (line.done) throw Error('stdio 已关闭')
    const packet = JSON.parse(line.value)
    expect(packet.id).toBe(id)
    if (packet.error) throw Error(packet.error.message)
    return packet.result
  }
  await request('initialize', {
    protocolVersion: '2025-11-25',
    clientInfo: { name: 'automation-test', version: '1.0' },
    capabilities: {},
  })
  send({ method: 'notifications/initialized' })
  const { tools } = await request('tools/list', {})
  expect(tools).toHaveLength(25)
  return {
    async call(name: string, args: object = {}) {
      const reply = await request('tools/call', { name, arguments: args })
      if (reply.isError) throw Error(reply.content[0].text)
      return JSON.parse(reply.content[0].text)
    },
    close: () => proc.stdin.end(),
  }
}
test('MCP 实际连接桌面工程，权限隔离、暂停、重启、接续制作及导出', async ({ page, request }) => {
  test.setTimeout(220000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  async function checkTaskCenter(state: '已暂停' | '制作中') {
    await click('任务中心')
    const center = page.getByRole('dialog', { name: '任务中心' })
    const task = center.getByRole('article').filter({ hasText: '自动导演' })
    await expect(task.getByText('Agent', { exact: true })).toBeVisible()
    await expect(task.getByText(state, { exact: true })).toBeVisible()
    await expect(task.getByRole('button', { name: state === '已暂停' ? '继续' : '暂停' })).toBeEnabled()
    await click('收起任务中心')
    await expect(center).not.toBeVisible()
  }
  const failures: string[] = []
  page.on('pageerror', (e) => failures.push(String(e)))
  await page.addInitScript(() =>
    localStorage.setItem(
      'muxu.agent-defaults.v2',
      JSON.stringify({
        mediaAgents: { image: { provider: 'demo' }, video: { provider: 'demo' } },
      }),
    ),
  )
  await page.route(/\/api\/(text|image|video|sound)$/, (route) => {
    failures.push(route.request().url())
    return route.abort()
  })
  await page.goto('/')
  await click('Agent 任务')
  await page.getByLabel('下次启动记住授权').check()
  await click('开启本机 MCP')
  await page.getByText('连接 Codex、Gemini CLI、Antigravity 或其他 MCP 客户端').click()
  await page.getByLabel('配置格式').selectOption('antigravity')
  await expect(page.locator('.automation details')).toContainText('mcp_config.json')
  await page.getByLabel('配置格式').selectOption('gemini')
  await expect(page.locator('.automation details')).toContainText('gemini mcp add --scope user')
  await page.getByLabel('配置格式').selectOption('json')
  const config = JSON.parse(await page.locator('.automation pre').first().innerText()).mcpServers.muxu
  const session = JSON.parse(await readFile(resolve('.local/automation-playwright/session.json'), 'utf8'))
  const forbidden = await request.post('/automation/command', {
    headers: { Origin: 'http://127.0.0.1:4319', Authorization: 'Bearer ' + session.token },
    data: { name: 'list_projects', args: {} },
  })
  expect(forbidden.status()).toBe(403)
  let bridge = await connect(config)
  try {
    const input = { title: '雨夜故事', idea: '夜雨中的重逢', requestId: 'create-1' }
    await expect(bridge.call('create_project', input)).rejects.toThrow(/只读/)
    await page.getByLabel('允许提交制作任务').check()
    await click('应用权限')
    const project = await bridge.call('create_project', input)
    expect((await bridge.call('create_project', input)).projectId).toBe(project.projectId)
    const target = { projectId: project.projectId, episode: 1 }
    const plan = await bridge.call('plan_episode', target)
    expect(plan.steps.map((s: { action: string }) => s.action)).toEqual([
      'generate_script',
      'generate_assets',
      'generate_storyboard',
      'generate_video',
      'generate_audio',
      'export_episode',
    ])
    const args = { ...target, requestId: 's1' }
    const job = await bridge.call('auto_direct', args)
    const lookup = { jobId: job.jobId }
    expect((await bridge.call('auto_direct', args)).jobId).toBe(job.jobId)
    await bridge.call('pause_job', lookup)
    await expect
      .poll(async () => (await bridge.call('get_job_status', lookup)).state, { timeout: 20000 })
      .toBe('paused')
    await click('关闭')
    await checkTaskCenter('已暂停')
    bridge.close()
    await page.reload()
    await click('Agent 任务')
    await expect(page.locator('.automation h3').first()).toContainText('已连接')
    await expect(page.locator('.automation article small')).toHaveText('已暂停')
    bridge = await connect(config)
    expect((await bridge.call('get_job_status', lookup)).state).toBe('paused')
    // Keep the real job running with playable clips until the browsing checks finish.
    let pendingExport: Route | undefined
    await page.route(
      '**/api/automation-export',
      (route) => {
        pendingExport = route
      },
      { times: 1 },
    )
    await bridge.call('resume_job', lookup)
    bridge.close()
    await page.waitForTimeout(1200)
    bridge = await connect(config)
    try {
      for (let i = 0; i < 144 && !pendingExport; i++) {
        const status = await bridge.call('get_job_status', lookup)
        expect(['running', 'queued'], JSON.stringify(status)).toContain(status.state)
        await page.waitForTimeout(1000)
      }
      expect(pendingExport).toBeDefined()
      await test.step('Agent 制作中可浏览资产、分镜并播放成片，仍禁止修改或重复制作', async () => {
        await click('关闭')
        await expect(button('Agent 任务')).toContainText('制作中')
        await checkTaskCenter('制作中')
        await page.locator('.project-card').click()
        await expect(page.getByLabel('第 1 集标题')).toBeDisabled()
        await click('制作资产库')
        await page.getByLabel('资产查看范围').selectOption('1')
        await expect(button('添加资产')).toBeDisabled()
        await click('分镜')
        await click('查看分镜')
        await expect(button('编辑镜头')).toBeDisabled()
        await click('剪辑')
        await expect(page.getByLabel('选择分集')).toBeEnabled()
        await page.locator('.pr-strip button').nth(1).click()
        await expect(page.getByTitle('下载此镜头')).toHaveAttribute('download', /镜头02\./)
        await expect(button('前移')).toBeDisabled()
        await expect(button('批量生成视频')).toBeDisabled()
        await click('从头连播')
        const player = page.locator('.pr-player video')
        await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
        await click('停止连播')
      })
    } finally {
      await pendingExport?.continue()
    }
    await expect(button('批量生成视频')).toBeEnabled({ timeout: 20000 })
    const result = await bridge.call('get_job_status', lookup)
    expect(result.state, JSON.stringify(result)).toBe('completed')
    expect((await stat(result.output)).size).toBeGreaterThan(5000)
    expect(result.output.startsWith(resolve('.local/automation-playwright/Exports'))).toBe(true)
    const ep = await bridge.call('get_project', target)
    expect(ep.items.length).toBeGreaterThan(0)
    expect(
      ep.items.every((s: { video: string; ambience: boolean }) => s.video === 'preview' && s.ambience),
    ).toBeTruthy()
    expect((await bridge.call('list_jobs')).length).toBe(1)
    expect((await bridge.call('auto_direct', args)).state).toBe('completed')
    await expect(
      bridge.call('repair_shot', { ...target, shot: 1, requestId: 'repair', overwrite: true }),
    ).rejects.toThrow(/未授权/)
    await click('Agent 任务')
    await click('关闭接入')
    await expect(page.locator('.automation h3').first()).toContainText('已关闭')
    await expect(bridge.call('list_projects')).rejects.toThrow(/请打开/)
    expect(failures).toEqual([])
  } finally {
    bridge.close()
  }
})
