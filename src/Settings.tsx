import { useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, CircleDashed, KeyRound, LogIn, RefreshCw } from 'lucide-react'
import { api, type ApiSection, type Connections, loginPending, message } from './api.ts'
import { Modal } from './ui.tsx'
import { labels } from './project.ts'
import {
  comfyImageModels,
  comfyVideoModels,
  comfyVideoStatus,
  h3Model,
  h3Inputs,
  h3AudioStatus,
  wan14Model,
  wanSoundModel,
  wanModel,
} from './media.ts'
import { saveModelDefaults } from './agentSettings.ts'
import { ImageApiSettings, imageApiChanges, type ImageApiDraft } from './ImageApiSettings.tsx'
import { VideoApiSettings, videoApiChanges, type VideoApiDraft } from './VideoApiSettings.tsx'
import { defaultTextTimeout, textTimeoutChoices } from './timeouts.ts'
import { isTextCLI, providerIds } from './types.ts'
import './settings.css'

type Props = {
  section?: ApiSection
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

export function Settings({ connections, refresh, close, section }: Props) {
  const imageSection = useRef<HTMLDetailsElement>(null)
  const videoSection = useRef<HTMLDetailsElement>(null)
  const [imageDraft, setImageDraft] = useState<ImageApiDraft | null>()
  const [videoDraft, setVideoDraft] = useState<VideoApiDraft | null>()
  const [errorSection, setErrorSection] = useState<ApiSection>()
  const [testing, setTesting] = useState(false)
  const custom = connections?.media?.customImage
  const customVideo = connections?.media?.customVideo
  function openApi(name: ApiSection) {
    const panel = name === 'imageApi' ? imageSection.current : videoSection.current
    if (panel) {
      panel.open = true
      panel.scrollIntoView({ block: 'start' })
    }
  }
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
  const missing5 = !comfyVideoStatus(comfy, wanModel.id)?.ready
  const missing14 = !comfyVideoStatus(comfy, wan14Model.id)?.ready

  async function run(action: Exclude<typeof busy, ''>, service?: 'sound' | 'h3') {
    if (busy || testing) return
    setError('')
    setErrorSection(undefined)
    setNote('')
    setBusy(action)
    let validating: ApiSection | undefined
    try {
      if (action === 'save') {
        const changes: Record<string, unknown> = { ...models }
        if (imageDraft !== undefined) {
          validating = 'imageApi'
          Object.assign(changes, imageApiChanges(imageDraft))
        }
        if (videoDraft !== undefined) {
          validating = 'videoApi'
          Object.assign(changes, videoApiChanges(videoDraft))
        }
        // Keep save failures visible next to the active form, even when the
        // server rejects the key after the public settings passed validation.
        if (videoDraft !== undefined && imageDraft !== undefined) validating = undefined
        if (preferCli !== undefined) changes.preferGeminiCli = preferCli
        if (timeoutMinutes !== undefined && timeoutMinutes !== activeTimeout)
          changes.textTimeoutMinutes = timeoutMinutes
        for (const [provider, value] of Object.entries(keys)) {
          if (value === null || value.trim()) changes[provider + 'Key'] = value?.trim() ?? ''
        }
        const updated = await api<Connections>('config', changes)
        validating = undefined
        refresh(updated)
        try {
          saveModelDefaults(updated)
        } catch {
          setError('设置已生效，但无法保存模型偏好，请检查本机存储空间。')
          return
        }
        close()
      } else if (action === 'comfyui' && connections) {
        const state = await api<NonNullable<Connections['media']>['comfyui']>(
          'start-comfy',
          service === 'h3'
            ? { h3: true }
            : service === 'sound'
              ? { model: wanSoundModel.id }
              : comfy?.canStart14
                ? { model: wan14Model.id }
                : {},
        )
        refresh({ ...connections, media: { ...connections.media, comfyui: state } })
        setNote('已启动本机 ComfyUI，请查看各模型的接入状态。')
      } else if (action === 'refresh') {
        refresh(await api<Connections>('status', { refresh: true }))
        setNote('已刷新连接状态。')
      } else {
        setNote(await api('login', { provider: action }))
      }
    } catch (e) {
      if (validating) {
        setErrorSection(validating)
        openApi(validating)
      }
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
        <fieldset className="stack" disabled={!!busy || testing}>
          <div className="row spread">
            <small>检查本机登录、密钥配置和制作工具，不调用模型。</small>
            <button type="button" className="btn" onClick={() => run('refresh')}>
              <RefreshCw size={14} />
              {busy === 'refresh' ? '刷新中…' : '刷新状态'}
            </button>
          </div>
          <details className="access-provider image-api" ref={imageSection} open={section === 'imageApi'}>
            <summary className="row">
              <ChevronDown size={15} />
              <strong>自定义图片 API</strong>
              <small>
                {imageDraft === null
                  ? '保存后清除'
                  : imageDraft
                    ? '待保存'
                    : custom?.model
                      ? custom.model + (custom.ready ? ' · 已配置' : ' · 需补充密钥')
                      : '手动配置接口地址、模型 ID 和密钥'}
              </small>
            </summary>
            <ImageApiSettings
              status={custom}
              draft={imageDraft}
              change={(v) => {
                setImageDraft(v)
                setError('')
              }}
              testing={testing}
              setTesting={setTesting}
            />
            {errorSection === 'imageApi' && error && <div role="alert">{error}</div>}
          </details>
          <details className="access-provider video-api" ref={videoSection} open={section === 'videoApi'}>
            <summary className="row">
              <ChevronDown size={15} />
              <strong>自定义视频 API</strong>
              <small>
                {videoDraft === null
                  ? '保存后清除'
                  : videoDraft
                    ? '待保存'
                    : customVideo?.model
                      ? customVideo.model + (customVideo.ready ? ' · 已配置' : ' · 需补充密钥')
                      : 'EvoLink 或火山方舟 · 手动配置'}
              </small>
            </summary>
            <VideoApiSettings
              status={customVideo}
              draft={videoDraft}
              change={(v) => {
                setVideoDraft(v)
                setError('')
              }}
            />
            {errorSection === 'videoApi' && error && <div role="alert">{error}</div>}
          </details>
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
                  id,
                  label,
                  kind: '图片',
                  status: comfy?.images?.[id],
                })),
                ...comfyVideoModels.map(({ id, label }) => ({
                  id,
                  label,
                  kind: '视频',
                  status: comfyVideoStatus(comfy, id),
                })),
              ].map(({ id, label, kind, status }) => (
                <section key={id} aria-label={id === wanModel.id ? '本机视频服务' : label}>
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
                  {id === wan14Model.id && comfy?.canStart14 ? (
                    <small>已安装，可在本机 8000 端口启动，不影响原有服务。</small>
                  ) : (
                    status?.detail && <small>{status.detail}</small>
                  )}
                  {id === wanSoundModel.id && (
                    <small>
                      {status?.ready
                        ? comfy?.videos?.[wanSoundModel.id]?.wanDeltas
                          ? '语音与骨骼增量已就绪'
                          : '原始权重可用，缺少独立增量。'
                        : '需要 S2V、Wav2Vec2 与四步适配器。'}
                      {!comfy?.videos?.[wanSoundModel.id]?.wanDeltas && <code>npm run comfy:s2v</code>}
                    </small>
                  )}
                  {id === wanSoundModel.id && comfy?.canStartSound && (
                    <>
                      <small>为 16 GB 显卡预留 4.5 GB。请避免同时运行其他渲染。</small>
                      <button
                        className="btn"
                        type="button"
                        disabled={!!busy}
                        onClick={() => void run('comfyui', 'sound')}
                      >
                        启动 S2V 优化服务
                      </button>
                    </>
                  )}
                  {id === wan14Model.id && <small>仅图生视频，需指定首帧或用 FLUX.2 Klein 4B 合成。</small>}
                  {id === h3Model.id && (
                    <>
                      <small>{h3Inputs}</small>
                      <small>{h3AudioStatus(status)}</small>
                      {status?.ready && !status.h3Audio && (
                        <small>
                          请在同一 ComfyUI 服务中检查 LoadAudio、MiniMaxH3AddGuide 和 H3 音频 VAE。
                        </small>
                      )}
                      {comfy?.canStartH3 && !status?.ready && (
                        <button
                          className="btn"
                          type="button"
                          disabled={!!busy}
                          onClick={() => void run('comfyui', 'h3')}
                        >
                          启动 H3 服务
                        </button>
                      )}
                    </>
                  )}
                  {id === wan14Model.id && connections && (
                    <small>
                      {comfy?.lightx2v?.ready ? (
                        'LightX2V 4 步加速已就绪 · 端口 ' + comfy.lightx2v.port
                      ) : comfy?.canStart14 || comfy?.canStart ? (
                        '启动本机 14B 服务后将检测 LightX2V 4 步加速。'
                      ) : (
                        <>
                          可选 4 步加速，安装后刷新状态。<code>npm run comfy:lightx2v</code>
                        </>
                      )}
                    </small>
                  )}
                </section>
              ))}
            </div>
            {(comfy?.canStart || comfy?.canStart14) && (
              <button type="button" className="btn" onClick={() => void run('comfyui')}>
                {busy === 'comfyui'
                  ? '正在启动本机服务…'
                  : comfy.canStart14
                    ? '启动 14B 服务'
                    : '启动本机 ComfyUI'}
              </button>
            )}
            {connections &&
              (missing5 || (missing14 && !comfy?.canStart14) || missingImages) &&
              !comfy?.canStart && (
                <small>
                  已安装时先启动本机服务，再点「刷新状态」。首次安装可在幕序组件或源码目录按需选择。
                  {missingImages && (
                    <>
                      图片模型运行 <code>npm run comfy:images</code>。
                    </>
                  )}
                  {missing5 && (
                    <>
                      默认视频模型 5B 运行 <code>npm run comfy:setup</code>。
                    </>
                  )}
                  {missing14 && !comfy?.canStart14 && (
                    <>
                      可选视频模型 A14B 运行 <code>npm run comfy:14b</code>。
                    </>
                  )}
                  {connections.desktop ? (
                    <>
                      随后执行 <code>npm run local:link</code> 并重启桌面版。
                    </>
                  ) : (
                    <>
                      随后执行 <code>npm run comfy:start</code>。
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
            <div className="row wrap image-api-link">
              <button type="button" className="btn" onClick={() => openApi('imageApi')}>
                添加自定义图片 API
              </button>
              <button type="button" className="btn" onClick={() => openApi('videoApi')}>
                添加自定义视频 API
              </button>
            </div>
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
            服务地址、模型 ID、生成选项、文本等待上限和 Gemini CLI
            偏好保存在本机。手动输入的密钥在退出服务后清除。云端生成会向所选服务发送创作资料，可能产生费用。ComfyUI
            在本机生成图片和视频。
            {connections?.desktop && (
              <a href="/licenses.txt" download="幕序第三方软件声明.txt" style={{ color: 'var(--accent)' }}>
                下载第三方软件声明
              </a>
            )}
          </small>
          {error && (
            <div role={errorSection ? undefined : 'alert'} className="access-error">
              {error}
            </div>
          )}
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
