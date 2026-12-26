import { useEffect, useRef, useState } from 'react'
import { Bot, Check, Copy, Download, LoaderCircle, Pause, Play } from 'lucide-react'
import { api, type Connections } from './api.ts'
import { Modal } from './ui.tsx'
import { saveProject, workflowLedgerFor } from './store.ts'
import { disabledAccess, safeError, WorkflowQueue } from './automationQueue.ts'
import { actionLabels } from './automationPlan.ts'
import { runMedia } from './automationMedia.ts'
import { runSteps, stepUsesExternal } from './automationSteps.ts'
import { receipt } from './localTake.ts'
import { background } from './background.ts'
import { wan14Model, wanSoundModel } from './media.ts'
import type { Access, WorkflowJob } from './automationTypes.ts'
import type { Project } from './types.ts'
import './automation.css'

type Config = { command: string; args: string[]; env?: Record<string, string> }
type ClientFormat = 'toml' | 'antigravity' | 'gemini' | 'json'
type InstallClient = 'codex' | 'antigravity' | 'gemini'
type ClientStatusMap = Record<
  InstallClient,
  { configured: boolean; skillInstalled: boolean; configPath: string }
>
type Packet = { id: string; name: string; args: Record<string, unknown> }
type Editor = {
  projects: Project[]
  connections?: Connections
  refreshConnections?: () => Promise<Connections | undefined>
  busy: (id: string) => boolean
  update: (p: Project) => void
  ready: boolean
}
const prefix = 'muxu.mcp.access.v1'
const stateText = {
  queued: '排队中',
  running: '运行中',
  pausing: '暂停中',
  paused: '已暂停',
  completed: '已完成',
  blocked: '受阻',
}

function savedAccess(): Access {
  try {
    const entry = JSON.parse(localStorage.getItem(prefix) || 'null')
    if (typeof entry?.scope === 'string' && entry.scope)
      return {
        scope: entry.scope,
        write: entry.write === true,
        external: entry.external === true,
        overwrite: entry.overwrite === true,
      }
  } catch {
    /* Corrupt preferences never grant access. */
  }
  return disabledAccess
}
function configText(config: Config, format: ClientFormat) {
  if (format !== 'toml') return JSON.stringify({ mcpServers: { muxu: config } }, null, 2)
  return [
    '[mcp_servers.muxu]',
    'command = ' + JSON.stringify(config.command),
    'args = ' + JSON.stringify(config.args),
    ...(config.env
      ? ['[mcp_servers.muxu.env]', 'MUXU_AUTOMATION_DIR = ' + JSON.stringify(config.env.MUXU_AUTOMATION_DIR)]
      : []),
  ].join('\n')
}
function geminiCliCommand(config: Config) {
  const quote = (s: string) => '"' + s.replace(/"/g, '\\"') + '"'
  const envArgs = Object.entries(config.env ?? {}).flatMap(([k, v]) => ['-e', quote(`${k}=${v}`)])
  return [
    'gemini mcp add --scope user',
    ...envArgs,
    'muxu',
    quote(config.command),
    '--',
    ...config.args.map(quote),
  ].join(' ')
}
function targetClient(format: ClientFormat): InstallClient | undefined {
  if (format === 'toml') return 'codex'
  if (format === 'antigravity' || format === 'gemini') return format
  return undefined
}
export function useAutomation(editor: Editor) {
  const current = useRef(editor)
  current.current = editor
  const client = useRef(crypto.randomUUID())
  const [queue, setQueue] = useState<WorkflowQueue>()
  const [config, setConfig] = useState<Config>()
  const [problem, setProblem] = useState('')
  const [show, setShow] = useState(false)
  const [, refresh] = useState(0)
  const active = editor.ready && !!editor.connections?.automation
  useEffect(() => {
    if (!active || queue) return
    const controller = new WorkflowQueue({
      projects: () => current.current.projects,
      ledger: workflowLedgerFor,
      busy: (id) => current.current.busy(id),
      connections: () => current.current.connections,
      refreshConnections: () =>
        current.current.refreshConnections
          ? current.current.refreshConnections()
          : api<Connections>('status', {}),
      startLocalService: async (service) => {
        const payload =
          service === 'h3'
            ? { h3: true }
            : service === 'wan14'
              ? { model: wan14Model.id }
              : service === 'wan-sound'
                ? { model: wanSoundModel.id }
                : {}
        await api('start-comfy', payload, AbortSignal.timeout(180000))
        return current.current.refreshConnections
          ? current.current.refreshConnections()
          : api<Connections>('status', {})
      },
      cancelPending: (runId) => receipt(runId, 'cancel'),
      withGpu: (id, signal, work) => background.withGpu(id, signal, work),
      changed: () => refresh((n) => n + 1),
      external: stepUsesExternal,
      run: (p, ctx) =>
        ['generate_audio', 'postprocess', 'export_episode'].includes(ctx.request.action)
          ? runMedia(p, ctx)
          : runSteps(p, ctx),
      persist: async (p, ledger) => {
        await saveProject(p, ledger)
        if (current.current.projects.find((item) => item.id === p.id) === p) return
        current.current.projects = [p, ...current.current.projects.filter((item) => item.id !== p.id)]
        current.current.update(p)
      },
      exportFile: async (blob, job, filename) => {
        const name =
          'E' + job.request.episode + '-' + job.jobId + (filename.endsWith('.mp4') ? '.mp4' : '.webm')
        const response = await fetch('/api/automation-export', {
          method: 'POST',
          body: blob,
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Muxu-Worker': client.current,
            'X-Muxu-Export': name,
          },
        })
        const result = await response.json()
        if (!response.ok || !result.value) throw Error(result.error || '写入成片失败。')
        return result.value
      },
    })
    setQueue(controller)
    controller.configure(savedAccess())
  }, [active, queue])
  const enabled = !!queue?.access.scope
  useEffect(() => {
    if (!enabled || !queue) return
    const abort = new AbortController()
    const signal = abort.signal
    const id = client.current
    const send = <T,>(op: string, data: object = {}) =>
      api<T>('automation', { client: id, op, ...data }, signal)
    async function listen(q: WorkflowQueue) {
      setProblem('')
      const info = await send<Config>('connect')
      setConfig(info)
      while (!signal.aborted) {
        const request = await send<Packet | null>('poll')
        if (!request) continue
        const reply = await q.call(request.name, request.args).then(
          (value) => ({ value }),
          (error) => ({ error: safeError(error) }),
        )
        await send('reply', { id: request.id, ...reply })
      }
    }
    void navigator.locks
      .request('muxu-automation', { ifAvailable: true }, async (lock) => {
        if (signal.aborted) return
        if (!lock) throw Error('已有另一个窗口接管 Agent 任务。')
        try {
          await listen(queue)
        } finally {
          await api('automation', { client: id, op: 'disconnect' }).catch(() => {})
        }
      })
      .catch((e) => {
        if (signal.aborted) return
        setProblem(safeError(e))
        queue.configure(disabledAccess)
      })
    return () => {
      abort.abort()
      setConfig(undefined)
    }
  }, [queue, enabled])
  const running = queue?.jobs.find((j) => ['running', 'pausing', 'queued'].includes(j.state))
  const open = () => setShow(true)
  const button = queue && (
    <>
      <button
        className={'btn project-folder automation-toggle' + (config ? ' online' : '')}
        aria-label="Agent 任务"
        onClick={open}
        title={running?.progress || problem || '本机 MCP 与制作队列'}
      >
        {running ? <LoaderCircle className="spin" size={16} /> : <Bot size={16} />}
        <span>{running ? '制作中' : problem ? '连接失败' : 'Agent 任务'}</span>
      </button>
      {show && (
        <AutomationPanel
          {...{ queue, config, problem }}
          projects={editor.projects}
          close={() => setShow(false)}
        />
      )}
    </>
  )
  return { button, running, locked: (id: string) => !!queue?.locked(id), open, queue }
}
function AutomationPanel({
  queue,
  config,
  problem,
  projects,
  close,
}: {
  queue: WorkflowQueue
  config?: Config
  problem: string
  projects: Project[]
  close: () => void
}) {
  const [access, edit] = useState<Access>({
    ...queue.access,
    scope: queue.access.scope || projects[0]?.id || 'new',
  })
  const [remember, setRemember] = useState(!!savedAccess().scope)
  const [format, setFormat] = useState<ClientFormat>('toml')
  const [clients, setClients] = useState<ClientStatusMap>()
  const [installing, setInstalling] = useState(false)
  const [notice, setNotice] = useState('')
  const active = !!queue.access.scope
  useEffect(() => {
    if (!config) return
    void api<ClientStatusMap>('mcp-clients', {})
      .then(setClients)
      .catch(() => {})
  }, [config])
  async function installClient(client: InstallClient) {
    setInstalling(true)
    try {
      const result = await api<{
        label: string
        configPath: string
        skillPath?: string
        clients?: ClientStatusMap
      }>('install-mcp', { client, installSkill: true })
      if (result.clients) setClients(result.clients)
      setNotice(
        `已写入 ${result.label} MCP 配置${result.skillPath ? '并安装导演 Skill' : ''}，重启或重连客户端即可生效。`,
      )
    } catch (e) {
      setNotice(safeError(e))
    } finally {
      setInstalling(false)
    }
  }
  const shared = access.scope === '*' || access.scope === 'new' || projects.some((p) => p.id === access.scope)
  const jobs = [...queue.jobs].reverse().filter((j) => projects.some((p) => p.id === j.request.projectId))
  function apply(next: Access) {
    queue.configure(next)
    try {
      if (next.scope && remember) localStorage.setItem(prefix, JSON.stringify(next))
      else localStorage.removeItem(prefix)
      setNotice('')
    } catch {
      setNotice('权限只在本次运行有效，无法保存设置。')
    }
  }
  async function control(j: WorkflowJob, stop: boolean) {
    try {
      await queue.call(stop ? 'pause_job' : 'resume_job', { jobId: j.jobId })
      setNotice('')
    } catch (e) {
      setNotice(safeError(e))
    }
  }
  return (
    <Modal title="Agent 任务" wide close={close}>
      <div className="automation">
        <div className="row spread">
          <h3>
            本机 MCP <small>{config ? '已连接' : active ? '连接中' : '已关闭'}</small>
          </h3>
          <div className="row">
            {active && (
              <button className="btn" onClick={() => apply(disabledAccess)}>
                关闭接入
              </button>
            )}
            <button className="primary" disabled={!shared} onClick={() => apply(access)}>
              {active ? '应用权限' : '开启本机 MCP'}
            </button>
          </div>
        </div>
        <p>只向同一 Windows 账号的本机客户端共享所选工程的剧本、分镜与制作状态。默认只读。</p>
        <label className="row">
          共享范围
          <select value={access.scope} onChange={(e) => edit({ ...access, scope: e.target.value })}>
            {!shared && <option value={access.scope}>原工程已删除</option>}
            <option value="new">仅 Agent 新建的工程</option>
            {projects.map((p) => (
              <option value={p.id} key={p.id}>
                {p.title}
              </option>
            ))}
            <option value="*">全部工程及新建权限</option>
          </select>
        </label>
        <div className="automation-checks">
          <label>
            <input
              type="checkbox"
              checked={access.write}
              onChange={(e) =>
                edit(
                  e.target.checked ? { ...access, write: true } : { ...disabledAccess, scope: access.scope },
                )
              }
            />
            允许提交制作任务
          </label>
          <label>
            <input
              type="checkbox"
              checked={access.external}
              disabled={!access.write}
              onChange={(e) => edit({ ...access, external: e.target.checked })}
            />
            允许联网模型（可能收费）
          </label>
          <label>
            <input
              type="checkbox"
              checked={access.overwrite}
              disabled={!access.write}
              onChange={(e) => edit({ ...access, overwrite: e.target.checked })}
            />
            允许返工及替换
          </label>
          <label>
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            下次启动记住授权
          </label>
        </div>
        {access.external && (
          <p>
            会按项目设置向编剧、导演或图片服务发送所需文字和参考素材。自动视频仅使用本机模型或已选的离线预演。
          </p>
        )}
        {config && (
          <details>
            <summary>连接 Codex、Gemini CLI、Antigravity 或其他 MCP 客户端</summary>
            <div className="row spread">
              <select
                aria-label="配置格式"
                value={format}
                onChange={(e) => setFormat(e.target.value as ClientFormat)}
              >
                <option value="toml">Codex · TOML</option>
                <option value="antigravity">Antigravity (agy) · JSON</option>
                <option value="gemini">Gemini CLI · JSON / 命令</option>
                <option value="json">通用 · JSON</option>
              </select>
              <div className="row">
                {targetClient(format) && (
                  <button
                    className="btn"
                    disabled={installing}
                    onClick={() => void installClient(targetClient(format)!)}
                  >
                    {clients?.[targetClient(format)!]?.configured ? (
                      <Check size={14} />
                    ) : (
                      <Download size={14} />
                    )}
                    {installing
                      ? '写入中…'
                      : clients?.[targetClient(format)!]?.configured
                        ? '更新配置与 Skill'
                        : '一键写入并装 Skill'}
                  </button>
                )}
                <button
                  className="btn"
                  onClick={() =>
                    void navigator.clipboard.writeText(configText(config, format)).then(
                      () => setNotice('配置已复制。'),
                      () => setNotice('无法访问剪贴板，请手动复制。'),
                    )
                  }
                >
                  <Copy size={14} />
                  复制配置
                </button>
              </div>
            </div>
            <pre>{configText(config, format)}</pre>
            {format === 'gemini' && (
              <>
                <div className="row spread">
                  <small>或直接在终端执行一条命令注册：</small>
                  <button
                    className="btn"
                    onClick={() =>
                      void navigator.clipboard.writeText(geminiCliCommand(config)).then(
                        () => setNotice('Gemini CLI 命令已复制。'),
                        () => setNotice('无法访问剪贴板，请手动复制。'),
                      )
                    }
                  >
                    <Copy size={14} />
                    复制命令
                  </button>
                </div>
                <pre>{geminiCliCommand(config)}</pre>
              </>
            )}
            <p>
              {format === 'toml'
                ? '目标配置：~/.codex/config.toml，导演 Skill：~/.codex/skills/muxu-director/SKILL.md。'
                : format === 'antigravity'
                  ? '目标配置：~/.gemini/config/mcp_config.json，导演 Skill：~/.gemini/config/skills/muxu-director/SKILL.md。'
                  : format === 'gemini'
                    ? '目标配置：~/.gemini/settings.json（mcpServers.muxu），导演 Skill：~/.gemini/skills/muxu-director/SKILL.md。'
                    : '将 muxu 合并到客户端的 mcpServers。'}
              重新连接客户端后，可让 Agent 列出工程、检查本机服务并预览第 1 集制作计划。
            </p>
          </details>
        )}
        {(notice || problem) && <p role="status">{notice || problem}</p>}
        <h3>
          制作队列 <small>{jobs.length} 项</small>
        </h3>
        <p>保持幕序运行。暂停会等当前步骤保存。重启后需手动继续，导出时请保持窗口可见。</p>
        {!jobs.length && (
          <div className="automation-empty">还没有任务。连接后可从 Agent 提交单镜或整集制作。</div>
        )}
        {jobs.map((j) => {
          const stop = ['running', 'queued', 'pausing'].includes(j.state)
          return (
            <article key={j.jobId}>
              <div className="row spread">
                <b>
                  {projects.find((p) => p.id === j.request.projectId)?.title} · 第 {j.request.episode} 集
                  {j.request.shot ? ' · 镜头 ' + j.request.shot : ''} · {actionLabels[j.request.action]}
                </b>
                <small>{stateText[j.state]}</small>
                {j.state !== 'completed' && (
                  <button
                    className="btn"
                    disabled={j.state === 'pausing' || !active}
                    onClick={() => void control(j, stop)}
                  >
                    {stop ? <Pause size={14} /> : <Play size={14} />} {stop ? '暂停' : '继续'}
                  </button>
                )}
              </div>
              <p>
                {j.error || j.progress} · {(j.elapsedMs / 1000).toFixed(1)} 秒
              </p>
              {j.output && <pre>{j.output}</pre>}
              <details>
                <summary>查看记录</summary>
                <pre>{[j.jobId, ...j.notes].join('\n')}</pre>
              </details>
            </article>
          )
        })}
      </div>
    </Modal>
  )
}
