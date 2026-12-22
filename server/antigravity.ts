import { tmpdir } from 'node:os'
import { run, type Command } from './cli-process.ts'

const loginNeeded = '请在 Antigravity CLI 登录后刷新状态。'
const updateNeeded = '请更新 Antigravity CLI 后刷新状态。'
const unsupported = /unknown (?:flag|option)|flag provided but not defined|unrecognized option/i
const signedOut = /not (?:signed|logged) in|authentication required|unauthenticated|未登录/i
export const antigravityEfforts = ['none', 'low', 'medium', 'high', 'xhigh', 'max']

// Both discoveries follow the same sign-in probe. Give slow installations
// extra startup time without stacking two full deadlines on a refresh.
export function antigravityProbeMs(kind: 'models' | 'image', elapsedMs: number) {
  const limit = kind === 'models' ? 14_000 : 16_000
  return Math.max(100, Math.min(limit, 20_000 - elapsedMs))
}

// Status and model discovery can start in parallel on first launch. Share
// that particular login probe, but always check again on the next refresh.
const loginProbes = new Map<string, ReturnType<typeof readLogin>>()
export function antigravityStatus(command: Command) {
  const key = JSON.stringify(command)
  const pending = loginProbes.get(key)
  if (pending) return pending
  const probe = readLogin(command).finally(() => loginProbes.delete(key))
  loginProbes.set(key, probe)
  return probe
}

// agy login --status is a status-only operation. Its output can contain the
// user's identity, so classify the exit status without returning any output.
async function readLogin(command: Command) {
  const signal = AbortSignal.timeout(10_000)
  let code: number | null = null
  let diagnostic = ''
  try {
    const stdout = await run(command, ['login', '--status'], '', tmpdir(), signal, {
      allowFailure: true,
      onStderr(text, exit) {
        diagnostic = text
        code = exit
      },
    })
    if (code === 0) return { ready: true, cli: true, detail: '已复用 Antigravity CLI 登录' }
    const output = diagnostic + '\n' + stdout
    if (unsupported.test(output)) return { ready: false, cli: true, detail: updateNeeded }
    // Windows can report both a keyring error and "not signed in" for the
    // same probe. Never encourage re-login when the check itself was blocked.
    if (code === 1 && !/access (?:is )?denied|permission denied|拒绝访问|timed? out/i.test(output)) {
      return { ready: false, cli: true, detail: loginNeeded }
    }
  } catch {
    if (!signal.aborted) return { ready: false, cli: true, detail: '无法启动 Antigravity CLI，请检查安装。' }
  }
  return { ready: false, cli: true, unverified: true, detail: '已找到 agy，登录状态暂未确认，可重试。' }
}

// Session overrides do not touch the user's settings.json. Only the CLI has
// access to its login. Disable slash/skill expansion and deny tool operations.
const settings = JSON.stringify({
  modelProvider: '',
  toolPermission: 'strict',
  allowNonWorkspaceAccess: false,
  permissions: {
    deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'],
  },
})

export async function antigravityText(
  command: Command,
  input: string,
  cwd: string,
  signal: AbortSignal,
  model?: string,
  effort?: string,
) {
  if (model && !/^[a-zA-Z0-9][\w.:-]{0,127}$/.test(model)) throw Error('Antigravity 模型 ID 不正确。')
  if (effort && (!model || !antigravityEfforts.includes(effort))) {
    throw Error('请检查 Antigravity 模型和思考强度。')
  }
  const args = [
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
    '--settings',
    settings,
  ]
  // One JSON line prevents user-supplied newlines from starting another turn.
  const message = JSON.stringify({ event: 'user', message: { content: input } }) + '\n'
  let diagnostic = ''
  let success = false
  const output = await run(command, args, message, cwd, signal, {
    allowFailure: true,
    onStderr(text, code) {
      diagnostic = text
      success = code === 0
    },
  })
  signal.throwIfAborted()
  // The final result is authoritative. Never return partial updates, reasoning,
  // CLI diagnostics or raw parser errors to the project.
  try {
    const final = JSON.parse(output.slice(output.lastIndexOf('\n') + 1))
    if (final?.event === 'result') {
      const result = final.result
      const text: string = typeof result?.response === 'string' ? result.response.trim() : ''
      if (success && result?.status === 'SUCCESS' && text) return text
      if (typeof result?.error === 'string') diagnostic += '\n' + result.error
    }
  } catch {
    // Empty or malformed CLI output is never a script.
  }
  if (unsupported.test(diagnostic)) throw Error(updateNeeded)
  if (/invalid model selection|invalid effort|unknown model|unsupported effort/i.test(diagnostic))
    throw Error('此模型或思考强度在 Antigravity 中不可用，请刷新模型列表并重新选择。')
  if (signedOut.test(diagnostic)) throw Error(loginNeeded)
  throw Error('Antigravity CLI 未返回完整正文，请检查登录、网络和可用额度。')
}
