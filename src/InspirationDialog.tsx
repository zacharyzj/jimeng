import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Sparkles } from 'lucide-react'
import { api, canUse, loginPending, message } from './api.ts'
import type { Connections } from './api.ts'
import { inspirationPrompt, offlineInspiration, readInspiration } from './inspiration.ts'
import type { Brief } from './inspiration.ts'
import { formatEpisodeMinutes, labels } from './project.ts'
import { providerIds, type AgentOptions, type Provider, type Style } from './types.ts'
import { optionSummary, invalidOptions } from './agentSettings.ts'
import { AgentSelect, Modal, RenderTime } from './ui.tsx'
import { defaultTextTimeout } from './timeouts.ts'

type Props = {
  brief: Brief & { style: Style }
  writer: Provider
  writerOptions?: AgentOptions
  connections?: Connections
  configure: () => void
  close: () => void
  occupied: boolean
  apply: (value: string) => void
}

export function InspirationDialog({
  brief,
  writer,
  writerOptions,
  connections,
  configure,
  close,
  occupied,
  apply,
}: Props) {
  const [choice, setChoice] = useState<Provider>()
  const [since, setSince] = useState(0)
  const busy = !!since
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  const available =
    providerIds.find((id) => connections?.providers[id]?.ready && !loginPending(id, connections)) ??
    providerIds.find((id) => loginPending(id, connections))
  const provider = choice ?? (writer === 'demo' ? (available ?? (connections ? 'demo' : 'codex')) : writer)
  const offline = provider === 'demo'
  const options = provider === writer ? writerOptions : undefined
  const summary = optionSummary(provider, options, connections)
  const invalid = invalidOptions(provider, options, connections)
  const ready = canUse(provider, connections) && !invalid

  function cancel() {
    request.current?.abort()
    close()
  }

  async function generate() {
    if (request.current || !ready) return
    const controller = new AbortController()
    request.current = controller
    setSince(Date.now())
    setError('')
    try {
      const value = offline
        ? offlineInspiration(brief)
        : readInspiration(
            await api(
              'text',
              { ...options, provider, prompt: inspirationPrompt(brief), refs: [] },
              controller.signal,
            ),
          )
      if (controller.signal.aborted) return
      if (occupied) setPreview(value)
      else apply(value)
    } catch (err) {
      if (!controller.signal.aborted) setError(message(err))
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSince(0)
    }
  }

  return (
    <Modal title="生成剧本提示词" close={cancel}>
      <div className="stack inspiration">
        <div className="row inspiration-style">
          <img src={brief.style.image} alt="" />
          <div>
            <b>{brief.style.name}</b>
            <small>
              {brief.audience} · {brief.count} 集
              {brief.episodeMinutes ? ' · 每集约 ' + formatEpisodeMinutes(brief.episodeMinutes) : ''} ·{' '}
              {brief.ratio}
              {brief.simpleScenes && ' · 简化场景'}
            </small>
          </div>
        </div>
        {preview ? (
          <>
            <p className="inspiration-preview">{preview}</p>
            <small>替换后可以继续编辑。取消将保留原有构想。</small>
          </>
        ) : (
          <>
            <label className="row spread">
              本次编剧
              {busy ? (
                labels[provider]
              ) : (
                <AgentSelect
                  name="本次编剧"
                  value={provider}
                  connections={connections}
                  onChange={(value) => {
                    setChoice(value)
                    setError('')
                  }}
                />
              )}
            </label>
            {summary && <small>{summary}</small>}
            {busy && !offline && (
              <RenderTime
                since={since}
                service={labels[provider]}
                minutes={connections?.textTimeoutMinutes ?? defaultTextTimeout}
              />
            )}
            <small>
              {loginPending(provider, connections) && '登录待验证，生成时将由本机 CLI 确认。'}
              {offline
                ? (available ? '' : '尚未接入编剧 Agent。') + '使用所选风格的本地示例，不调用模型。'
                : !connections
                  ? '正在检查模型接入情况，也可以选择离线演示。'
                  : invalid
                    ? '当前列表不支持已保存的编剧设置，请返回「生成设置」修改。'
                    : !ready
                      ? '请先接入 ' + labels[provider] + '，或切换到其他编剧。'
                      : '仅发送风格名称与描述、观众、集数' +
                        (brief.episodeMinutes ? '、每集时长' : '') +
                        '和画面比例' +
                        (brief.simpleScenes ? '，并要求简化场景' : '') +
                        '。调用 ' +
                        labels[provider] +
                        ' 可能产生费用。'}
              {occupied && ' 已有创作构想，生成后可先预览。'}
            </small>
            {error && (
              <small className="warn" role="alert">
                {error}
              </small>
            )}
          </>
        )}
        <div className="row wrap">
          {!busy && !preview && (
            <button className="soft" onClick={() => configure()}>
              模型接入设置
            </button>
          )}
          <div className="spacer" />
          <button className="btn" onClick={cancel}>
            {busy ? '取消生成' : '取消'}
          </button>
          {preview ? (
            <button className="primary" onClick={() => apply(preview)}>
              替换创作构想
            </button>
          ) : (
            <button className="primary" disabled={busy || !ready} onClick={generate}>
              {busy ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}
              {busy ? '正在生成' : offline ? '使用离线示例' : error ? '重试' : '生成提示词'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
