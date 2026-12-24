import { Clapperboard, Palette, PenLine, Settings2 } from 'lucide-react'
import type { ApiSection, Connections } from './api.ts'
import { effortLabel, invalidOptions, modelsFor, roleIds, type AgentSettings } from './agentSettings.ts'
import { roles } from './project.ts'
import { isTextCLI, type AgentOptions, type Provider } from './types.ts'
import { AgentSelect } from './ui.tsx'
import { MediaAgents } from './MediaAgents.tsx'
import { wanLabel } from './media.ts'
import './agents.css'

type Props = AgentSettings & {
  change: (settings: AgentSettings) => void
  connections?: Connections
  configure: (section?: ApiSection) => void
  scope: 'defaults' | 'project'
  saveFailed?: boolean
}

const roleIcons = { writer: PenLine, analyst: Palette, director: Clapperboard }

export function SceneOption({
  local,
  videoModel,
  checked,
  change,
  busy,
  compact,
}: {
  local: boolean
  videoModel?: string
  checked?: boolean
  change: (enabled: boolean) => void
  busy?: boolean
  compact?: boolean
}) {
  const hint = local
    ? '写剧本和分镜时优先安排一至两人同框，每镜一个动作。群戏拆成特写、反应镜头和画外声，保留关键情节。'
    : '请在视频生成中选择 ComfyUI 本机。切换回来后会恢复之前的选择。'
  return (
    <label className={'scene-option' + (compact ? ' scene-compact' : '')} title={hint}>
      <input
        type="checkbox"
        aria-label="简化场景"
        checked={local && checked === true}
        disabled={!local || busy}
        onChange={(e) => change(e.target.checked)}
      />
      <span>简化场景</span>
      {!compact && (
        <>
          <span className="scene-model">{local ? wanLabel(videoModel) : 'Wan 2.2'}</span>
          <small>{hint}</small>
        </>
      )}
    </label>
  )
}

export function Agents({
  agents,
  agentOptions,
  mediaAgents,
  simpleScenes,
  change,
  connections,
  configure,
  scope,
  saveFailed,
}: Props) {
  return (
    <div className="agent-settings">
      <div className="row spread">
        <small className={saveFailed ? 'warn' : ''}>
          {saveFailed
            ? '自动保存失败，请检查本机存储空间。'
            : scope === 'defaults'
              ? '自动保存为新建项目的默认分工'
              : '自动保存到当前项目'}
        </small>
        <button className="soft" onClick={() => configure()}>
          <Settings2 size={15} />
          模型接入设置
        </button>
      </div>
      <div className="agent-table">
        <div className="agent-row agent-head" aria-hidden="true">
          <span>角色</span>
          <span>服务</span>
          <span>模型</span>
          <span>思考强度</span>
        </div>
        {roleIds.map((role) => {
          const title = roles[role]
          const Icon = roleIcons[role]
          const provider = agents[role]
          const offline = provider === 'demo'
          const current = agentOptions?.[role]
          const model = current?.model || ''
          const effort = current?.effort || ''
          const models = modelsFor(provider, connections)
          const selected = models.find((m) => m.id === model)
          const levels = selected?.efforts || []
          const invalid = invalidOptions(provider, current, connections)
          function set(next: AgentOptions, service: Provider = provider) {
            change({
              agents: { ...agents, [role]: service },
              agentOptions: { ...agentOptions, [role]: next },
              mediaAgents,
              simpleScenes,
            })
          }
          return (
            <div key={role} className="agent-row agent-line">
              <strong className="row">
                <Icon size={16} />
                {title}
              </strong>
              <AgentSelect
                name={title}
                value={provider}
                connections={connections}
                onChange={(v) => set({}, v)}
              />
              <label>
                <small>模型</small>
                <select
                  aria-label={title + '模型'}
                  title={model || undefined}
                  value={model}
                  disabled={offline}
                  onChange={(e) => {
                    const next = models.find((m) => m.id === e.target.value)
                    if (!next) set({})
                    else if (effort && next.efforts.includes(effort)) set({ model: next.id, effort })
                    else set({ model: next.id })
                  }}
                >
                  <option value="">{offline ? '离线模板' : '跟随服务默认'}</option>
                  {model && !selected && <option value={model}>{model} · 已保存</option>}
                  {models.map((m) => (
                    <option key={m.id} value={m.id} title={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <small>思考强度</small>
                <select
                  aria-label={title + '思考强度'}
                  value={effort}
                  disabled={!effort && !levels.length}
                  onChange={(e) => set(e.target.value ? { model, effort: e.target.value } : { model })}
                >
                  <option value="">
                    {offline ? '不适用' : !model ? '先选模型' : !levels.length ? '不可调' : '模型默认'}
                  </option>
                  {effort && !levels.includes(effort) && (
                    <option value={effort} disabled>
                      {effortLabel(effort)} · 已保存
                    </option>
                  )}
                  {levels.map((level) => (
                    <option key={level} value={level}>
                      {effortLabel(level)}
                    </option>
                  ))}
                </select>
              </label>
              {invalid ? (
                <small className="agent-note warn">
                  当前列表不支持已保存的选择，请重新选择模型或思考强度。
                </small>
              ) : model && !selected ? (
                <small className="agent-note">已保存的模型不在当前列表中，仍会按原模型 ID 请求。</small>
              ) : null}
            </div>
          )
        })}
      </div>
      {Object.values(agents).some(isTextCLI) && (
        <small>编剧、美术统筹和分镜导演通过 Antigravity 或 DeepSeek Harness 工作时，只发送文字。</small>
      )}
      <MediaAgents
        value={mediaAgents}
        change={(next) => change({ agents, agentOptions, mediaAgents: next, simpleScenes })}
        connections={connections}
        configure={configure}
      />
      <SceneOption
        local={mediaAgents.video.provider === 'comfyui' || mediaAgents.premiumVideo?.provider === 'comfyui'}
        videoModel={mediaAgents.video.model}
        checked={simpleScenes}
        change={(enabled) => change({ agents, agentOptions, mediaAgents, simpleScenes: enabled })}
      />
    </div>
  )
}
