import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import sea from 'node:sea'

import { cliEnv, codexProbeMs, run, type Command } from './cli-process.ts'
import { antigravityStatus, antigravityText } from './antigravity.ts'
import { harnessStatus, harnessText } from './harness.ts'

type CLI = 'codex' | 'gemini' | 'antigravity' | 'harness'
const windows = process.platform === 'win32'

// Avoid passing prompts, file names or command-line arguments through a shell,
// including npm and desktop .cmd shims. Resolve their fixed entry points instead.
export function findCLI(name: CLI): Command | undefined {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  // In a SEA, process.execPath is the studio itself. Do not relaunch it as
  // Node or as a CLI, even through a symlink or a renamed executable.
  const self = windows && sea.isSea() ? statSync(process.execPath, { bigint: true }) : undefined
  function available(file: string) {
    if (!existsSync(file)) return false
    if (!self) return true
    try {
      const info = statSync(file, { bigint: true })
      return info.isFile() && (info.dev !== self.dev || info.ino !== self.ino)
    } catch {
      return false
    }
  }
  const local = process.env.LOCALAPPDATA
  if (windows && local && isAbsolute(local) && name === 'antigravity') {
    dirs.push(join(local, 'agy', 'bin'))
  }
  if (windows && name === 'harness') {
    // Match the official resources/runtime/cli/bin/dsh.cmd bundled with Desktop.
    // Keep the Electron flag local to this child, never to the studio itself.
    const roots = [local && join(local, 'Programs'), process.env.ProgramFiles]
      .filter((p): p is string => !!p && isAbsolute(p))
      .map((p) => join(p, 'DeepSeek Harness'))
    for (const dir of dirs) {
      if (dir.toLowerCase().endsWith('\\resources\\runtime\\cli\\bin')) roots.push(join(dir, '../../../..'))
    }
    for (const root of roots) {
      const exe = join(root, 'DeepSeek Harness.exe')
      const resources = join(root, 'resources')
      const archive = join(resources, 'app.asar')
      if (!available(exe) || !existsSync(archive) || !existsSync(join(resources, 'runtime/cli/bin/dsh.cmd')))
        continue
      const entry = join(archive, 'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')
      return { exe, args: ['--expose-internals', entry], env: { ELECTRON_RUN_AS_NODE: '1' } }
    }
  }
  const binary = name === 'antigravity' ? 'agy' : name === 'harness' ? 'dsh' : name
  for (const dir of dirs) {
    const exe = join(dir, windows ? binary + '.exe' : binary)
    if (available(exe)) return { exe, args: [] }
    if (!windows || name === 'antigravity') continue
    const js = join(
      dir,
      'node_modules',
      name === 'codex'
        ? '@openai/codex/bin/codex.js'
        : name === 'harness'
          ? '@deepseek-ai/dsh/lib/bin.js'
          : '@google/gemini-cli/bundle/gemini.js',
    )
    if (!existsSync(js)) continue
    const node = self
      ? [dir, ...dirs].map((folder) => join(folder, 'node.exe')).find(available)
      : process.execPath
    if (node) return { exe: node, args: [js] }
  }
}

export async function cliStatus(name: CLI) {
  const command = findCLI(name)
  if (!command) {
    const label =
      name === 'antigravity' ? 'Antigravity (agy)' : name === 'harness' ? 'DeepSeek Harness (dsh)' : name
    return { ready: false, cli: false, detail: '未安装 ' + label + ' CLI' }
  }
  if (name === 'antigravity') return antigravityStatus(command)
  if (name === 'harness') return harnessStatus(command)
  if (name === 'gemini') {
    // Gemini CLI has no login-status command. Never read or copy OAuth credentials.
    const dir = join(process.env.GEMINI_CLI_HOME || homedir(), '.gemini')
    const ready = existsSync(join(dir, 'oauth_creds.json'))
    return {
      ready,
      cli: true,
      detail: ready ? '检测到 Gemini CLI 登录缓存' : '请登录 Gemini CLI 或配置 API Key',
    }
  }
  const ready = await run(command, ['login', 'status'], '', tmpdir(), AbortSignal.timeout(codexProbeMs)).then(
    () => true,
    () => false,
  )
  return { ready, cli: true, detail: ready ? 'Codex CLI 已登录' : '请登录 Codex CLI' }
}

export async function login(name: CLI): Promise<string> {
  if (name !== 'codex' && name !== 'gemini') throw new Error('请选择 Codex 或 Gemini。')
  const command = findCLI(name)
  const manual = name === 'codex' ? 'codex login' : 'gemini'
  if (!command)
    throw new Error('请先安装 ' + (name === 'codex' ? '@openai/codex' : '@google/gemini-cli') + '。')
  if (!windows) return '请在本机终端执行 ' + manual + '，完成登录后刷新状态。'
  // This is the only interactive action. Send the executable and fixed arguments
  // separately, so no path or input supplied by a browser becomes shell code.
  const powershell = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const args = name === 'codex' ? [...command.args, 'login'] : command.args
  const script = `$ErrorActionPreference = 'Stop'
    $opts = @{ FilePath = $env:STUDIO_CLI; WorkingDirectory = $env:USERPROFILE; WindowStyle = 'Normal' }
    if ($env:STUDIO_ARGS) { $opts.ArgumentList = $env:STUDIO_ARGS }
    Start-Process @opts`
  await new Promise<void>((resolve, reject) => {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 20_000,
      env: { ...cliEnv(), STUDIO_CLI: command.exe, STUDIO_ARGS: args.map((a) => '"' + a + '"').join(' ') },
    })
    const fail = () => reject(new Error('无法打开登录窗口，请在终端执行 ' + manual + '。'))
    child.once('error', fail)
    child.once('exit', (code) => (code === 0 ? resolve() : fail()))
  })
  return name === 'codex'
    ? '请在浏览器完成 Codex 登录，然后刷新连接状态。'
    : '请在打开的 Gemini 终端中使用 /auth 登录 Google，然后刷新连接状态。'
}

const codexOptions = [
  'exec',
  '--ephemeral',
  '--ignore-user-config',
  '--sandbox',
  'read-only',
  '--skip-git-repo-check',
  '-c',
  'web_search="disabled"',
  '-c',
  'approval_policy="never"',
  ...[
    'shell_tool',
    'unified_exec',
    'apps',
    'plugins',
    'hooks',
    'multi_agent',
    'view_image',
    'image_generation',
    'browser_use',
    'computer_use',
  ].flatMap((feature) => ['--disable', feature]),
]

export async function cliText(
  name: CLI,
  prompt: string,
  refs: { mime_type: string; data: string }[],
  model: string | undefined,
  signal: AbortSignal,
  effort?: string,
): Promise<string> {
  const command = findCLI(name)
  if (!command) throw new Error('请先安装 ' + name + ' CLI 并登录。')
  const options = model ? ['--model', model] : []
  const dir = await mkdtemp(join(tmpdir(), 'jimeng-'))
  try {
    const files: string[] = []
    for (const ref of refs) {
      signal.throwIfAborted()
      const ext = ref.mime_type === 'video/quicktime' ? 'mov' : ref.mime_type.split('/')[1]
      const filename = 'reference-' + files.length + '.' + ext
      await writeFile(join(dir, filename), Buffer.from(ref.data, 'base64'), { mode: 0o600 })
      files.push(filename)
    }
    const input = '你是短剧编创助手。只直接输出所需内容，禁止调用工具和执行命令。\n' + prompt
    if (name === 'antigravity') return await antigravityText(command, input, dir, signal, model, effort)
    if (name === 'harness') return await harnessText(command, input, dir, signal, model, effort)
    if (name === 'codex') {
      if (effort) options.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort))
      const args = [...codexOptions, ...options, ...files.flatMap((file) => ['--image', file]), '-']
      return await run(command, args, input, dir, signal)
    }
    const policy = join(dir, 'deny-tools.toml')
    await writeFile(policy, '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n')
    // Headless Gemini requires a trusted cwd. Trust only our freshly created,
    // private scratch directory for this invocation, never the user's project.
    await mkdir(join(dir, '.gemini'))
    await writeFile(
      join(dir, '.gemini', 'settings.json'),
      JSON.stringify({
        hooksConfig: { enabled: false },
        tools: { core: [] },
        modelConfigs:
          model && effort
            ? {
                customOverrides: [
                  {
                    match: { model },
                    modelConfig: {
                      generateContentConfig: { thinkingConfig: { thinkingLevel: effort.toUpperCase() } },
                    },
                  },
                ],
              }
            : undefined,
      }),
    )
    const args = [
      '--skip-trust',
      '--admin-policy',
      policy,
      '--extensions',
      'none',
      '--allowed-mcp-server-names',
      'none',
      ...options,
      '--output-format',
      'json',
      '--prompt',
      '按上述要求直接回答。',
    ]
    // Gemini expands @path before inference. Only generated attachment names can use it.
    const text = input.replaceAll('@', '＠') + '\n' + files.map((file) => '@' + file).join(' ')
    const result = await run(command, args, text, dir, signal)
    try {
      const { response } = JSON.parse(result)
      if (typeof response === 'string') return response.trim()
    } catch {
      /* Never forward raw CLI logs or parser excerpts to the browser. */
    }
    throw new Error('Gemini CLI 未返回正文，请检查登录状态和 CLI 版本。')
  } finally {
    await rm(dir, { force: true, recursive: true, maxRetries: 3 })
  }
}
