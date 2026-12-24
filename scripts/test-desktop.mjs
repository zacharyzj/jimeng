import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { expect } from '@playwright/test'

assert.equal(process.platform, 'win32', '请在 Windows 上验证桌面版。')
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const checkAccounts = process.argv[2] === '--verify-cli'
const checkComponents = process.argv[2] === '--verify-components'
const source =
  process.argv[2] && !checkAccounts && !checkComponents
    ? resolve(process.argv[2])
    : new URL(`../release/MuxuStudio-${version}-win-x64.exe`, import.meta.url)

// Windows must launch this as a GUI application, without first creating a console.
const file = await open(source)
try {
  const { buffer } = await file.read(Buffer.alloc(4096))
  const pe = buffer.readUInt32LE(0x3c)
  assert.equal(buffer.readUInt32LE(pe), 0x4550, '缺少 PE 签名')
  assert.equal(buffer.readUInt16LE(pe + 24 + 68), 2, 'EXE 应使用 Windows GUI 子系统')
} finally {
  await file.close()
}

const host = '127.0.0.1'
async function unusedPort() {
  const probe = createServer().listen(0, host)
  await once(probe, 'listening')
  const { port } = probe.address()
  probe.close()
  await once(probe, 'close')
  return port
}
const port = await unusedPort()
const origin = `http://${host}:${port}`
const temp = await realpath(tmpdir())
const prefix = '幕序 桌面验收-'
const cwd = await mkdtemp(join(temp, prefix))
const exe = join(cwd, '独立 工作室.exe')
const windows = process.env.SystemRoot
const powershell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const children = []
const log = join(cwd, '独立数据', 'MuxuStudio', 'startup.log')
const reviewOrder = join(cwd, 'review-order.txt')

async function launch(step) {
  // Normal packaging uses no model keys or actual CLIs. The optional account
  // check probes login state only, with the same isolated WebView2 profile.
  let path = join(windows, 'System32')
  if (step === 'reopen') {
    // Mimic an npm-installed Codex on a private PATH. The real desktop UI, service,
    // request validation and CLI adapter run end-to-end without account access.
    const bin = join(cwd, 'node_modules', '@openai', 'codex', 'bin')
    await mkdir(bin, { recursive: true })
    await copyFile(process.execPath, join(cwd, 'node.exe'))
    await writeFile(
      join(bin, 'codex.js'),
      `
      if (process.argv.slice(2).join(' ') === 'login status') process.exit(0)
      if (process.argv[2] !== 'exec') process.exit(1)
      const model = process.argv.indexOf('--model')
      if (model === -1 || process.argv[model + 1] !== 'gpt-6.3-astra') process.exit(3)
      if (!process.argv.includes('model_reasoning_effort="high"')) process.exit(4)
      const prompt = require('node:fs').readFileSync(0, 'utf8')
      if (prompt.includes('逐集审阅全剧并改一改第二集的灯光')) {
        const first = prompt.includes('舱门打开。')
        const second = prompt.includes('主控室熄灯。')
        if (first === second || prompt.includes('门口伏笔') !== second) process.exit(5)
        const episode = first ? '1' : '2'
        if (!prompt.includes('"当前集":' + episode)) process.exit(6)
        require('node:fs').appendFileSync(${JSON.stringify(reviewOrder)}, episode)
        if (first) {
          console.log(JSON.stringify({reply:'第一集建议',summary:'门口伏笔',edits:[]}))
          process.exit(0)
        }
        console.log(JSON.stringify({reply:'用红灯制造悬念。', summary:'红灯预警', edits:[
          {episode:2, field:'body', before:'主控室熄灯。', after:'主控室只剩一盏红灯。'}
        ]}))
        process.exit(0)
      }
      for (const part of ['未来科幻', '太空科幻', '3 集', '9:16', '剧本提示词']) {
        if (!prompt.includes(part)) process.exit(2)
      }
      console.log('请写《星舰失重》，让银灰色舱壁倒映出不属于船员的影子。')
    `,
    )
    path = cwd + ';' + path
  }
  // Windows file dialogs resolve these through the test process's USERPROFILE.
  // Always give the sandbox a real shell root, including on a clean machine.
  for (const folder of ['Desktop', 'Documents', 'Downloads'])
    await mkdir(join(cwd, folder), { recursive: true })
  const child = spawn(exe, [], {
    cwd,
    stdio: 'ignore',
    env: {
      SystemRoot: windows,
      windir: windows,
      ProgramData: process.env.ProgramData,
      ProgramFiles: process.env.ProgramFiles,
      'ProgramFiles(x86)': process.env['ProgramFiles(x86)'],
      PATH: path,
      USERPROFILE: cwd,
      LOCALAPPDATA: cwd,
      TEMP: cwd,
      TMP: cwd,
      ...(step === 'accounts' || step === 'components'
        ? {
            USERPROFILE: process.env.USERPROFILE,
            APPDATA: process.env.APPDATA,
            LOCALAPPDATA: process.env.LOCALAPPDATA,
            DSH_HOME: process.env.DSH_HOME,
            PATH: process.env.PATH,
          }
        : {}),
      MUXU_DESKTOP_TEST_DIR: join(cwd, '独立数据'),
      MUXU_DESKTOP_TEST_PORT: String(port),
      MUXU_DESKTOP_TEST_STEP: step,
    },
  })
  const closed = new Promise((done) => child.once('close', done))
  children.push({ child, closed })
  await once(child, 'spawn')
  return { child, closed }
}

async function waitForExit(instance) {
  const code = await Promise.race([instance.closed, delay(15_000, 'timeout', { ref: false })])
  assert.equal(code, 0, '桌面进程未正常退出')
}

async function openDesktop(step) {
  const instance = await launch(step)
  const prefix = 'PASS ' + step + ' '
  for (let i = 0; i < 500; ++i) {
    assert.equal(instance.child.exitCode, null, '桌面进程启动后意外退出')
    const startup = await readFile(log, 'utf8').catch(() => '')
    const pass = startup.split(/\r?\n/).find((line) => line.startsWith(prefix))
    if (pass) return { ...instance, result: JSON.parse(pass.slice(prefix.length)) }
    await delay(200)
  }
  throw new Error('未检测到内嵌工作室窗口')
}

async function closeDesktop(instance) {
  const pid = instance.child.pid
  await promisify(execFile)(
    powershell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$p = Get-Process -Id ${pid} -ErrorAction Stop; if ($p.MainWindowHandle -eq [IntPtr]::Zero -or !$p.CloseMainWindow()) { exit 1 }`,
    ],
    { windowsHide: true, timeout: 10_000 },
  )
  await waitForExit(instance)
  await expect
    .poll(
      async () => {
        try {
          await fetch(origin, { signal: AbortSignal.timeout(1000) })
          return false
        } catch (e) {
          return e.cause?.code === 'ECONNREFUSED'
        }
      },
      { timeout: 10_000, message: '关闭窗口后本地服务仍在运行' },
    )
    .toBe(true)
}

try {
  await copyFile(source, exe)
  const first = await openDesktop('create')
  const outside = await fetch(origin + '/api/status', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(3000),
  })
  assert.equal(outside.status, 403, '未授权的请求不应能读取桌面版模型状态')
  await waitForExit(await launch('repeat'))
  assert.equal(first.child.exitCode, null, '重复启动不应关闭原窗口')
  assert.ok(first.result)
  await closeDesktop(first)
  const second = await openDesktop('reopen')
  assert.equal(second.result, first.result, '原项目未能重新打开')
  assert.equal(await readFile(reviewOrder, 'utf8'), '12', '编剧应按顺序各审阅一集')
  await closeDesktop(second)
  const lines = (await readFile(log, 'utf8')).split(/\r?\n/)
  assert.ok(
    lines.includes('WanOptions create') && lines.includes('WanOptions reopen'),
    '首次打开和重启后都应可选 Wan 5B、A14B，且保留 5B 选择',
  )
  const folders = lines
    .filter((line) => line.startsWith('ProjectFolder '))
    .map((line) => line.slice('ProjectFolder '.length))
  assert.equal(folders.length, 2, '每次点击只能打开一个固定的项目目录')
  assert.equal(folders[0], folders[1], '重启后项目目录应保持不变')
  assert.equal(basename(folders[0]), 'IndexedDB')
  assert.ok(folders[0].startsWith(join(dirname(log), 'WebView2') + '\\'))
  assert.ok(
    (await readdir(folders[0])).includes(`http_127.0.0.1_${port}.indexeddb.leveldb`),
    '应定位到当前工作室的项目数据库',
  )
  console.log(
    '桌面版验收通过，已验证 GUI 窗口、Wan 5B 和 A14B 选项、三位助手与图片和视频设置重启恢复、模拟 CLI 参数与示例、编剧逐集审阅与改稿、项目持久化、打开本地路径、重复启动与退出清理。',
  )
  if (checkComponents) {
    await copyFile(
      join(process.env.LOCALAPPDATA, 'MuxuStudio', 'local-components.json'),
      join(dirname(log), 'local-components.json'),
    )
    const instance = await openDesktop('components')
    await closeDesktop(instance)
    assert.deepEqual(
      instance.result,
      [true, true, true, true, true, true],
      '桌面版未能识别 ComfyUI、配音、口型、配乐、分段同步或画面增强组件',
    )
    console.log('已通过真实 EXE 确认本机图像、视频、配音、口型、配乐、LatentSync 分段、超分和补帧组件。')
  }
  if (checkAccounts) {
    const accounts = await openDesktop('accounts')
    await closeDesktop(accounts)
    assert.deepEqual(
      accounts.result,
      [true, true],
      '桌面窗口未能同时确认 Antigravity 和 DeepSeek Harness 登录',
    )
    console.log('已通过实际 EXE 确认 Antigravity、DeepSeek Harness 的本机登录，未调用模型。')
  }
} catch (error) {
  console.error(
    await readFile(join(cwd, '独立数据', 'MuxuStudio', 'startup.log'), 'utf8').catch(
      () => '未能读取桌面启动日志',
    ),
  )
  throw error
} finally {
  for (const { child } of children) {
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill()
  }
  await Promise.all(children.map(({ closed }) => closed))
  const directory = await realpath(cwd)
  assert.equal(directory, cwd)
  assert.equal(dirname(directory), temp)
  assert.ok(basename(directory).startsWith(prefix))
  await rm(directory, { recursive: true, force: true, maxRetries: 12 })
}
