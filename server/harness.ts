import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { run, type Command } from './cli-process.ts'

// dsh headless disables GUI credentials by default. Opt in for this invocation
// only via the official --patch interface, leaving Desktop and CLI profiles intact.
// The account service owns the credentials. Never inspect its file or tokens.
const checkAccount = `
export const inject = ['deepseekAccount']
export async function apply(ctx) {
  const exit = ctx.get('appExit')
  try {
    const {status} = await ctx.deepseekAccount.getState()
    if (status === 'credential-stored' || status === 'signed-out') {
      process.stdout.write('MUXU_DSH:' + status + '\\n')
      exit(0)
      return
    }
  } catch {}
  exit(1)
}
`

const textOnly = `
export const inject = ['tools', 'deepseekAccount', 'agentDefaultModel']
export async function apply(ctx, expected) {
  try {
    const {status} = await ctx.deepseekAccount.getState()
    if (status !== 'credential-stored') {
      process.stderr.write('MUXU_DSH:signed-out\\n')
      ctx.get('appExit')(1)
      return
    }
    const selected = ctx.agentDefaultModel.currentSelection()
    if (selected.provider !== 'deepseek-account' || selected.model !== expected.model ||
        (expected.reasoningEffort && selected.reasoningEffort !== expected.reasoningEffort)) {
      process.stderr.write('MUXU_DSH:selection-mismatch\\n')
      ctx.get('appExit')(1)
      return
    }
    ctx.tools.guard(() => 'This writing task does not permit tool calls.')
    ctx.on('agent/created', ({agent}) => { agent.ctx.tools.restrict({allow: []}) })
    ctx.provide('muxuTextOnly', true)
  } catch {
    ctx.get('appExit')(1)
  }
}
`

export async function harnessArgs(dir: string, probe: boolean, model?: string, effort?: string) {
  const plugin = join(dir, 'studio.mjs')
  const patch = join(dir, 'studio.yml')
  // Each headless invocation starts a new agent. Do not call saveSelection(),
  // which would overwrite the user's own Harness profile.
  const selection = {
    provider: 'deepseek-account',
    model: model || 'deepseek-flash',
    ...(effort ? { reasoningEffort: effort } : {}),
  }
  const rows: unknown[] = [
    ...['credentials', 'authorization', 'deepseek-account'].map((id) => ({ id, disabled: false })),
    ...['session-title-llm', 'agent-instructions', 'skill-filesystem', 'tool-web'].map((id) => ({
      id,
      disabled: true,
    })),
    { id: 'agent-default-model', config: selection },
    { id: 'session-persistence-jsonl', config: { root: join(dir, 'sessions') } },
    {
      id: 'system-prompt',
      config: { personaPrefix: '你是中文短剧编创助手。只输出用户要求的正文，不使用工具。' },
    },
    { insert: [{ id: 'muxu-writing', name: pathToFileURL(plugin).href, config: selection }] },
  ]
  if (probe) {
    // No task runner or model provider is needed just to query the local state.
    rows.push({ id: 'headless-runner', disabled: true }, { id: 'llm-deepseek-account', disabled: true })
  } else {
    rows.push({ id: 'headless-runner', inject: ['headlessStartup', 'muxuTextOnly'] })
  }
  await writeFile(plugin, probe ? checkAccount : textOnly, { mode: 0o600 })
  await writeFile(patch, JSON.stringify(rows), { mode: 0o600 })
  return [
    '--profile',
    'headless',
    '--patch',
    patch,
    '--permission-mode',
    'read-only',
    '--approval-policy',
    'never',
    '-',
  ]
}

function harnessEnv(cwd: string) {
  return { DSH_TELEMETRY_DISABLED: '1', DSH_AGENTS_HOME: join(cwd, 'agents') }
}

export async function harnessStatus(command: Command) {
  let dir
  try {
    dir = await mkdtemp(join(tmpdir(), 'muxu-dsh-'))
    const args = await harnessArgs(dir, true)
    const result = await run(command, args, '', dir, AbortSignal.timeout(20_000), { env: harnessEnv(dir) })
    if (result.split(/\r?\n/).includes('MUXU_DSH:credential-stored')) {
      return { cli: true, ready: true, detail: '已检测到 DeepSeek Harness 本地登录' }
    }
    if (result.split(/\r?\n/).includes('MUXU_DSH:signed-out')) {
      return { cli: true, ready: false, detail: '请在 DeepSeek Harness 登录账号，然后刷新状态' }
    }
  } catch {
    // A timeout or incompatible CLI must not disable other connected writers.
  } finally {
    if (dir) await rm(dir, { force: true, recursive: true, maxRetries: 3 }).catch(() => {})
  }
  return {
    cli: true,
    ready: false,
    unverified: true,
    detail: '未能确认 Harness 登录，请检查 CLI 版本或刷新状态',
  }
}

export async function harnessText(
  command: Command,
  input: string,
  cwd: string,
  signal: AbortSignal,
  model?: string,
  effort?: string,
) {
  signal.throwIfAborted()
  const args = await harnessArgs(cwd, false, model, effort)
  let signedOut = false
  let mismatch = false
  try {
    const answer = await run(command, args, input, cwd, signal, {
      env: harnessEnv(cwd),
      onStderr: (text) => {
        signedOut = text.includes('MUXU_DSH:signed-out')
        mismatch = text.includes('MUXU_DSH:selection-mismatch')
      },
    })
    if (answer) return answer
  } catch {
    signal.throwIfAborted()
  }
  if (signedOut) throw new Error('请在 DeepSeek Harness 登录账号，然后刷新状态。')
  if (mismatch) throw new Error('DeepSeek Harness 未能应用所选模型或思考强度，请检查版本和模型设置。')
  throw new Error('DeepSeek Harness 未能完成生成，请检查 CLI 版本、账号状态或可用额度。')
}
