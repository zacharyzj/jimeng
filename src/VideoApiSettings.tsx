import {
  blankVideoSettings,
  sameVideoEndpoint,
  videoSettings,
  type CustomVideoSettings,
  type CustomVideoStatus,
} from './customVideo.ts'

export type VideoApiDraft = { settings: CustomVideoSettings; key: string | null }

export function videoApiChanges(draft: VideoApiDraft | null) {
  if (!draft) return { customVideo: null }
  const key = draft.key?.trim()
  return {
    customVideo: videoSettings(draft.settings),
    ...(key || draft.key === null ? { customVideoKey: key || '' } : {}),
  }
}

type Props = {
  status?: CustomVideoStatus
  draft?: VideoApiDraft | null
  change: (draft: VideoApiDraft | null) => void
}

export function VideoApiSettings({ status, draft, change }: Props) {
  const settings =
    draft?.settings ?? (draft === undefined ? status?.settings : undefined) ?? blankVideoSettings
  const key = draft === undefined ? '' : draft ? draft.key : null
  const { url, model, protocol, noKey, mode, resolution, audio, uploadPath } = settings
  const evolink = protocol === 'evolink'
  const upload = evolink && mode === 'image'
  const existing = status?.hasKey && sameVideoEndpoint(status.settings, settings)
  function update(patch: Partial<CustomVideoSettings>, nextKey = key) {
    const next = { ...settings, ...patch }
    const changed = next.url !== url || next.protocol !== protocol
    if (changed || next.mode !== 'image') delete next.uploadPath
    change({ settings: next, key: next.noKey ? null : changed || noKey ? '' : nextKey })
  }
  return (
    <div className="video-api-body">
      <small>按服务商文档填写基础地址和视频模型 ID。保存时不调用模型，生成视频可能收费。</small>
      <div className="video-api-fields">
        <label>
          接口格式
          <select
            aria-label="视频接口格式"
            value={protocol}
            onChange={(e) =>
              update({ protocol: e.target.value as CustomVideoSettings['protocol'], noKey: false })
            }
          >
            <option value="evolink">EvoLink</option>
            <option value="ark">火山方舟</option>
          </select>
        </label>
        <label>
          基础地址（含 {evolink ? '/v1' : '/api/v3'}）
          <input
            aria-label="视频 API 地址"
            autoComplete="off"
            spellCheck={false}
            maxLength={1024}
            placeholder="填写包含版本路径的 Base URL"
            value={url}
            onChange={(e) => update({ url: e.target.value })}
          />
        </label>
        <label>
          视频模型 ID
          <input
            aria-label="视频模型 ID"
            autoComplete="off"
            spellCheck={false}
            maxLength={192}
            placeholder="输入服务商提供的模型 ID"
            value={model}
            onChange={(e) => update({ model: e.target.value })}
          />
        </label>
        <label>
          视频 API Key
          <input
            aria-label="视频 API Key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            maxLength={2048}
            disabled={noKey}
            value={key ?? ''}
            placeholder={
              noKey ? '无需密钥' : existing && key !== null ? '本次已配置，留空不变' : '仅本次运行有效'
            }
            onChange={(e) => update({}, e.target.value)}
          />
        </label>
      </div>
      <div className="row wrap">
        <label className="row">
          <input
            type="checkbox"
            aria-label="视频无需密钥"
            checked={!!noKey}
            onChange={(e) => update({ noKey: e.target.checked })}
          />
          无需密钥
        </label>
        {existing && (
          <button type="button" className="btn" onClick={() => update({}, key === null ? '' : null)}>
            {key === null ? '撤销清除' : '清除视频密钥'}
          </button>
        )}
      </div>
      <div className="row wrap video-api-options">
        <label className="row">
          生成模式
          <select
            aria-label="视频生成模式"
            value={mode}
            onChange={(e) => update({ mode: e.target.value as CustomVideoSettings['mode'] })}
          >
            <option value="text">文生视频</option>
            <option value="image">图生视频（指定首帧）</option>
          </select>
        </label>
        <label className="row">
          分辨率
          <select
            aria-label="视频接口分辨率"
            value={resolution}
            onChange={(e) => update({ resolution: e.target.value as CustomVideoSettings['resolution'] })}
          >
            {['480p', '720p', '1080p', '4k'].map((size) => (
              <option key={size} value={size}>
                {size === '4k' ? '4K' : size}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          <input
            type="checkbox"
            aria-label="生成声音"
            checked={audio}
            onChange={(e) => update({ audio: e.target.checked })}
          />
          生成声音
        </label>
      </div>
      {upload && (
        <label className="video-api-upload">
          首帧上传路径
          <input
            aria-label="首帧上传路径"
            autoComplete="off"
            spellCheck={false}
            maxLength={256}
            placeholder="填写以 / 开头、相对基础地址的同源路径"
            value={uploadPath ?? ''}
            onChange={(e) => update({ uploadPath: e.target.value })}
          />
        </label>
      )}
      <small>
        {mode === 'text'
          ? '仅发送视频提示词，不发送首帧。'
          : upload
            ? '使用分镜首帧或上传的首帧。上传接口需接收图片二进制，并在 url 或 data.url 中返回 HTTPS 链接。'
            : '分镜首帧或手动指定的首帧会随视频提示词直接发送至方舟协议接口。'}
        请确认所选模型支持该分辨率和声音设置。
      </small>
      <div className="row spread wrap">
        <button type="button" className="btn" onClick={() => change(null)}>
          清空视频接入
        </button>
        <button type="submit" className="primary">
          保存并返回
        </button>
      </div>
    </div>
  )
}
