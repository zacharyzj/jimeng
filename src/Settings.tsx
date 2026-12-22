import { useState } from 'react'
import { CheckCircle2, ChevronDown, CircleDashed, KeyRound, LogIn, RefreshCw } from 'lucide-react'
import { api, type Connections, loginPending, message } from './api.ts'
import { Modal } from './ui.tsx'
import { labels } from './project.ts'
import { comfyImageModels, wanModel } from './media.ts'
import { saveModelDefaults } from './agentSettings.ts'
import { defaultTextTimeout, textTimeoutChoices } from './timeouts.ts'
import { isTextCLI, providerIds } from './types.ts'
import './settings.css'

type Props = {
  connections?: Connections
  refresh: (next?: Connections) => void
  close: () => void
}
type ID = (typeof providerIds)[number]
function supportsApiKey(id: ID) {
  return id === 'gemini' || id === 'deepseek'
}
const modelFields: [keyof Connections['models'], string][] = [
  ['codexModel', 'Codex 文本'],
  ['deepseekModel', 'DeepSeek 文本'],
  ['geminiModel', 'Gemini 文本'],
  ['imageModel', 'Gemini 图片'],
  ['videoModel', 'Gemini 视频'],
]

export function Settings({ connections, refresh, close }: Props) {
  const [models, setModels] = useState<Connections['models']>({})
  const [preferCli, setPreferCli] = useState<boolean>()
  const [timeoutMinutes, setTimeoutMinutes] = useState<number>()
  const activeTimeout = connections?.textTimeoutMinutes ?? defaultTextTimeout
  // Blank means unchanged. Only an explicit removal (null) sends an empty value.
  const [keys, setKeys] = useState<Record<'gemini' | 'deepseek', string | null>>({ gemini: '', deepseek: '' })
  const [busy, setBusy] = useState<'save' | 'refresh' | 'codex' | 'gemini' | 'comfyui' | ''>('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const comfy = connections?.media?.comfyui
  const missingImages = comfyImageModels.some(({ id }) => !comfy?.images?.[id]?.ready)

  async function run(action: Exclude<typeof busy, ''>) {
    if (busy) return
    setError('')
    setNote('')
    setBusy(action)
    try {
      if (action === 'save') {
        const changes: Record<string, string | boolean | number> = { ...models }
        if (preferCli !== undefined) changes.preferGeminiCli = preferCli
        if (timeoutMinutes !== undefined && timeoutMinutes !== activeTimeout)
          changes.textTimeoutMinutes = timeoutMinutes
        for (const [provider, value] of Object.entries(keys)) {
          if (value === null || value.trim()) changes[provider + 'Key'] = value?.trim() ?? ''
        }
        const updated = await api<Connections>('config', changes)
        refresh(updated)
        try {
          saveModelDefaults(updated)
        } catch {
          setError('设置已生效，但无法保存模型偏好，请检查本机存储空间。')
          return
        }
        close()
      } else if (action === 'comfyui' && connections) {
        const state = await api<NonNullable<Connections['media']>['comfyui']>('start-comfy')
        refresh({ ...connections, media: { ...connections.media, comfyui: state } })
        setNote('已启动本机 ComfyUI，请查看各模型的接入状态。')
      } else if (action === 'refresh') {
        refresh(await api<Connections>('status', { refresh: true }))
        setNote('已刷新连接状态。')
      } else {
        setNote(await api('login', { provider: action }))
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy('')
    }
  }

  function providerRow(id: ID) {
    const state = connections?.providers[id]
    const name = labels[id]
    const keyed = supportsApiKey(id)
    const saved = keyed && connections?.keys[id]
    const removing = keyed && keys[id] === null
    const canLogin = (id === 'codex' || id === 'gemini') && state?.cli
    const pending = loginPending(id, connections)
    return (
      <section key={id} className="access-provider">
        <div className="row spread">
          <div className="row access-name">
            {state?.ready && !pending ? (
              <CheckCircle2 size={17} className="access-ready" />
            ) : (
              <CircleDashed size={17} />
            )}
            <strong>{name}</strong>
            <small className={pending ? 'access-pending' : ''}>
              {pending
                ? '登录待验证'
                : keyed && state?.api && !(id === 'gemini' && connections?.preferGeminiCli)
                  ? saved
                    ? '已配置密钥'
                    : '使用环境变量'
                  : (state?.detail ?? (connections ? '未检测到此服务' : '正在检测…'))}
            </small>
          </div>
          {canLogin && (
            <button type="button" className="btn" aria-label={'登录 ' + name} onClick={() => run(id)}>
              <LogIn size={15} />
              {busy === id ? '打开中…' : '登录'}
            </button>
          )}
        </div>
        {id === 'codex' && state?.cli && (
          <small>
            {connections?.media?.codexImage
              ? '生图复用 Codex 的 ChatGPT 登录，可能消耗订阅额度。成图也可能保存在 Codex 本机目录。'
              : '生图需用 ChatGPT 登录 Codex CLI，无法直接使用 API Key。请核对登录方式并刷新状态。'}
          </small>
        )}
        {isTextCLI(id) && state && (pending || state.ready || !state.cli) && (
          <small>
            {pending
              ? state.detail || '生成时由官方 CLI 验证登录。'
              : state.ready
                ? id === 'antigravity'
                  ? connections?.media?.antigravityImage
                    ? '已检测到内置图片工具，可使用本机登录试用生图。当前 CLI 未提供视频生成。'
                    : '已接入文字创作，未检测到图片工具。可刷新状态重新检测。'
                  : '自动复用本机 CLI 登录，仅用于文字任务。'
                : '请先安装官方 CLI 并登录，再刷新状态。'}
          </small>
        )}
        {(id === 'codex' || id === 'gemini') && state && !state.cli && !state.api && (
          <small>
            可在终端安装 <code>npm install -g {id === 'codex' ? '@openai/codex' : '@google/gemini-cli'}</code>
          </small>
        )}
        {keyed && (
          <div className="row">
            <label className="access-key">
              <KeyRound size={15} />
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-label={name + ' API Key'}
                disabled={removing}
                maxLength={512}
                value={keys[id] ?? ''}
                placeholder={
                  removing
                    ? '保存后清除本次设置'
                    : state?.api
                      ? '输入新密钥以替换，留空不变'
                      : '输入 ' + name + ' API Key'
                }
                onChange={(e) => setKeys({ ...keys, [id]: e.target.value })}
              />
            </label>
            {saved && (
              <button
                type="button"
                className="btn"
                aria-label={(removing ? '撤销清除 ' : '清除 ') + name + ' 密钥'}
                onClick={() => setKeys({ ...keys, [id]: removing ? '' : null })}
              >
                {removing ? '撤销' : '清除'}
              </button>
            )}
          </div>
        )}
        {id === 'gemini' && (
          <>
            {state?.cli && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={preferCli ?? connections?.preferGeminiCli ?? false}
                  onChange={(e) => setPreferCli(e.target.checked)}
                />
                文本始终使用 Gemini CLI 登录
              </label>
            )}
            <small>Gemini 的图片和视频生成需要 API Key。文本默认优先使用 API Key。</small>
          </>
        )}
      </section>
    )
  }

  return (
    <Modal title="模型接入设置" close={close} wide>
      <form
        className="access-form"
        onSubmit={(e) => {
          e.preventDefault()
          run('save')
        }}
      >
        <fieldset className="stack" disabled={!!busy}>
          <div className="row spread">
            <small>检查本机登录、密钥配置和制作工具，不调用模型。</small>
            <button type="button" className="btn" onClick={() => run('refresh')}>
              <RefreshCw size={14} />
              {busy === 'refresh' ? '刷新中…' : '刷新状态'}
            </button>
          </div>
          <div className="access-sources">
            <div className="stack">
              <h4>本机 CLI</h4>
              {providerIds.filter((id) => !supportsApiKey(id)).map(providerRow)}
            </div>
            <div className="stack">
              <h4>API 接入与 Gemini CLI</h4>
              {providerIds.filter(supportsApiKey).map(providerRow)}
            </div>
          </div>
          <section className="access-provider">
            <label className="row spread wrap">
              <strong>文本任务等待上限</strong>
              <select
                aria-label="文本任务等待上限"
                value={timeoutMinutes ?? activeTimeout}
                onChange={(e) => setTimeoutMinutes(Number(e.target.value))}
              >
                {textTimeoutChoices.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes} 分钟{minutes === defaultTextTimeout && '（默认）'}
                  </option>
                ))}
              </select>
            </label>
            <small>仅对单次文本请求生效。逐集审阅时，每集独立计时。</small>
          </section>
          <section className="local-media-service" aria-label="本机 ComfyUI">
            <strong>ComfyUI 本机</strong>
            <div className="local-models">
              {[
                ...comfyImageModels.map(({ id, label }) => ({
                  label,
                  kind: '图片',
                  status: comfy?.images?.[id],
                })),
                { label: wanModel.label, kind: '视频', status: comfy },
              ].map(({ label, kind, status }) => (
                <section key={label} aria-label={kind === '视频' ? '本机视频服务' : label}>
                  <div className="row access-name">
                    {status?.ready ? (
                      <CheckCircle2 size={17} className="access-ready" />
                    ) : (
                      <CircleDashed size={17} />
                    )}
                    <strong>{label}</strong>
                  </div>
                  <small>
                    {!connections ? '检测中…' : '本机' + kind + (status?.ready ? '已就绪' : '待接入')}
                    {status?.port ? ' · 127.0.0.1:' + status.port : ''}
                  </small>
                  {status?.detail && <small>{status.detail}</small>}
                </section>
              ))}
            </div>
            {comfy?.canStart && (
              <button type="button" className="btn" onClick={() => void run('comfyui')}>
                {busy === 'comfyui' ? '正在启动本机服务…' : '启动本机 ComfyUI'}
              </button>
            )}
            {connections && (!comfy?.ready || missingImages) && !comfy?.canStart && (
              <small>
                已安装时先启动本机服务，再点「刷新状态」。首次安装可在幕序组件或源码目录按需执行
                {missingImages && (
                  <>
                    图片模型安装命令 <code>npm run comfy:images</code>
                  </>
                )}
                {missingImages && !comfy?.ready && ' 或 '}
                {!comfy?.ready && (
                  <>
                    视频模型安装命令 <code>npm run comfy:setup</code>
                  </>
                )}
                {connections.desktop ? (
                  <>
                    ，随后执行 <code>npm run local:link</code> 并重启桌面版。
                  </>
                ) : (
                  <>
                    ，随后执行 <code>npm run comfy:start</code>。
                  </>
                )}
              </small>
            )}
          </section>
          <details>
            <summary className="row">
              <ChevronDown size={15} />
              自定义模型 ID <small>可选，留空使用默认模型</small>
            </summary>
            <div className="access-models">
              {modelFields.map(([key, title]) => (
                <label key={key}>
                  {title}
                  <input
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={128}
                    placeholder="默认"
                    value={models[key] ?? connections?.models[key] ?? ''}
                    onChange={(e) => setModels({ ...models, [key]: e.target.value.trim() })}
                  />
                </label>
              ))}
            </div>
          </details>
          <small>
            模型 ID、文本等待上限和 Gemini CLI
            偏好保存在本机。手动输入的密钥在退出服务后清除。云端生成会向所选服务发送创作资料，可能产生费用。ComfyUI
            在本机生成图片和视频。
            {connections?.desktop && (
              <a href="/licenses.txt" download="幕序第三方软件声明.txt" style={{ color: 'var(--accent)' }}>
                下载第三方软件声明
              </a>
            )}
          </small>
          {error && <div role="alert">{error}</div>}
          {note && <div role="status">{note}</div>}
          <div className="row access-actions">
            <button type="button" className="btn" onClick={close}>
              取消
            </button>
            <button type="submit" className="primary">
              {busy === 'save' ? '保存中…' : '保存设置'}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  )
}
