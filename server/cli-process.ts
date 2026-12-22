import { spawn } from 'node:child_process'
import { join } from 'node:path'

export type Command = { exe: string; args: string[]; env?: Record<string, string> }
// Sign-in status and the parallel image capability check should have the same budget.
export const codexProbeMs = 14_000
const windows = process.platform === 'win32'

type RunOptions = {
  env?: Record<string, string>
  allowFailure?: boolean
  onStderr?: (text: string, code: number | null) => void
}

export function cliEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(DEEPSEEK_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|OPENAI_API_KEY|CODEX_API_KEY|ANTHROPIC_API_KEY|ELECTRON_RUN_AS_NODE|MUXU_DESKTOP_TICKET|NODE_OPTIONS)$/i.test(
        key,
      )
    )
      delete env[key]
  }
  return env
}

export function run(
  command: Command,
  args: string[],
  input: string,
  cwd: string,
  signal: AbortSignal,
  options: RunOptions = {},
) {
  signal.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command.exe, [...command.args, ...args], {
      shell: false,
      windowsHide: true,
      detached: !windows,
      cwd,
      env: { ...cliEnv(), ...command.env, ...options.env, NO_BROWSER: 'true' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stopping = false
    const stop = () => {
      if (!child.pid || stopping || child.exitCode !== null) return
      stopping = true
      // The npm wrapper may have started a separate native process.
      if (windows) {
        const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
        spawn(taskkill, ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' })
          .on('error', () => child.kill())
          .on('exit', (code) => {
            if (code !== 0 && child.exitCode === null) child.kill()
          })
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill()
        }
      }
    }
    signal.addEventListener('abort', stop, { once: true })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      if (options.onStderr && stderr.length < 65536) stderr += chunk.slice(0, 65536 - stderr.length)
    })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      if (stopping) return
      output += chunk
      if (output.length > 8_000_000) {
        reject(new Error('CLI 输出过长，请缩小生成范围。'))
        stop()
      }
    })
    child.once('error', () => reject(new Error('无法启动 CLI，请检查安装与权限。')))
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      options.onStderr?.(stderr, code)
      if (signal.aborted) reject(signal.reason)
      else if (code !== 0 && !options.allowFailure)
        reject(new Error('CLI 运行失败，请检查登录状态、模型名称、网络和可用额度。'))
      else resolve(output.trim())
    })
    child.stdin.on('error', () => {}) // A failed CLI can exit before stdin finishes.
    child.stdin.end(input)
  })
}
