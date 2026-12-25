import { test, expect } from '@playwright/test'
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
  expect(tools).toHaveLength(20)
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
  const click = async (name: string) => page.getByRole('button', { name, exact: true }).click()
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
  await page.getByText('连接 Codex 或其他 MCP 客户端').click()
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
    bridge.close()
    await page.reload()
    await click('Agent 任务')
    await expect(page.locator('.automation h3').first()).toContainText('已连接')
    await expect(page.locator('.automation article small')).toHaveText('已暂停')
    bridge = await connect(config)
    expect((await bridge.call('get_job_status', lookup)).state).toBe('paused')
    await bridge.call('resume_job', lookup)
    bridge.close()
    await page.waitForTimeout(1200)
    bridge = await connect(config)
    let result
    for (let i = 0; i < 144; i++) {
      result = await bridge.call('get_job_status', lookup)
      if (!['running', 'queued'].includes(result.state)) break
      await page.waitForTimeout(1000)
    }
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
    await click('关闭接入')
    await expect(page.locator('.automation h3').first()).toContainText('已关闭')
    await expect(bridge.call('list_projects')).rejects.toThrow(/请打开/)
    expect(failures).toEqual([])
  } finally {
    bridge.close()
  }
})
