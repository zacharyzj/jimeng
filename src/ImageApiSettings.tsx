import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, message } from './api.ts'
import {
  blankImageSettings,
  imageProtocols,
  imageSettings,
  sameImageEndpoint,
  type CustomImageSettings,
  type CustomImageStatus,
} from './customImage.ts'

export type ImageApiDraft = { settings: CustomImageSettings; key: string | null }

export function imageApiChanges(draft: ImageApiDraft | null, testing = false) {
  if (!draft) return { customImage: null }
  const key = draft.key?.trim()
  return {
    customImage: imageSettings(draft.settings, testing),
    ...(key || draft.key === null ? { customImageKey: key || '' } : {}),
  }
}

function normalized(settings: CustomImageSettings) {
  try {
    return imageSettings({ ...settings, model: '' }, true)
  } catch {
    return undefined
  }
}

type Props = {
  status?: CustomImageStatus
  draft?: ImageApiDraft | null
  change: (draft: ImageApiDraft | null) => void
  testing: boolean
  setTesting: (testing: boolean) => void
}

export function ImageApiSettings({ status, draft, change, testing, setTesting }: Props) {
  const [error, setError] = useState('')
  const [found, setFound] = useState<{ models: string[]; count: number }>()
  const settings =
    draft?.settings ?? (draft === undefined ? status?.settings : undefined) ?? blankImageSettings
  const key = draft === undefined ? '' : draft ? draft.key : null
  const { url, protocol, model, references, noKey, size, resolution, resolutionField } = settings
  const gateway = protocol === 'gateway'
  const base = normalized(settings)
  const existing = !!(base && status?.hasKey && sameImageEndpoint(status.settings, base))
  const suffix =
    protocol === 'chat'
      ? '/chat/completions'
      : protocol === 'gemini'
        ? '/models/…:generateContent'
        : protocol === 'images' && references
          ? '/images/generations 或 /images/edits'
          : '/images/generations'
  function update(patch: Partial<CustomImageSettings>, nextKey = key) {
    const next = { ...settings, ...patch }
    const endpointChanged = next.url !== url || next.protocol !== protocol
    if (endpointChanged || next.noKey !== noKey || nextKey !== key) setFound(undefined)
    setError('')
    change({ settings: next, key: next.noKey ? null : endpointChanged && key !== null ? '' : nextKey })
  }
  async function discover() {
    setError('')
    setFound(undefined)
    setTesting(true)
    try {
      const payload = imageApiChanges({ settings, key }, true)
      setFound(await api('test-image-api', payload))
    } catch (e) {
      setError(message(e))
    } finally {
      setTesting(false)
    }
  }
  return (
    <div className="image-api-body">
      <small>按接口文档选择请求格式，填写基础地址和模型 ID。地址如有版本路径，请一并填写。</small>
      <div className="image-api-fields">
        <label>
          接口格式
          <select
            aria-label="图片接口格式"
            value={protocol}
            onChange={(e) => {
              const protocol = e.target.value as CustomImageSettings['protocol']
              setFound(undefined)
              setError('')
              change({ settings: { ...blankImageSettings, protocol, url, model }, key: '' })
            }}
          >
            {Object.entries(imageProtocols).map(([id, label]) => (
              <option value={id} key={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          API 地址 · Base URL
          <input
            aria-label="图片 API 地址"
            autoComplete="off"
            spellCheck={false}
            maxLength={1024}
            placeholder={protocol === 'gemini' ? 'https://example.com/v1beta' : 'https://example.com/v1'}
            value={url}
            onChange={(e) => update({ url: e.target.value })}
          />
        </label>
      </div>
      <div className="image-api-fields">
        <label>
          图片模型 ID
          <input
            aria-label="图片模型 ID"
            list={found?.models.length ? 'image-api-models' : undefined}
            autoComplete="off"
            spellCheck={false}
            maxLength={192}
            placeholder={found?.models.length ? '选择或输入模型 ID' : '输入图片模型 ID'}
            value={model}
            onChange={(e) => update({ model: e.target.value })}
          />
          <datalist id="image-api-models">
            {found?.models.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
        </label>
        <label>
          图片 API Key
          <input
            aria-label="图片 API Key"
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
          <input type="checkbox" checked={!!noKey} onChange={(e) => update({ noKey: e.target.checked })} />
          无需密钥
        </label>
        {existing && !noKey && (
          <button type="button" className="btn" onClick={() => update({}, key === null ? '' : null)}>
            {key === null ? '撤销清除' : '清除图片密钥'}
          </button>
        )}
        <label className="row">
          <input
            type="checkbox"
            aria-label="发送参考图"
            checked={references}
            onChange={(e) => update({ references: e.target.checked })}
          />
          发送参考图
        </label>
        <select
          aria-label="图片接口尺寸"
          value={size}
          disabled={gateway && resolutionField === 'size'}
          onChange={(e) => update({ size: e.target.value as CustomImageSettings['size'] })}
        >
          <option value="auto">
            {gateway && resolutionField === 'size' ? '固定分辨率' : '服务默认尺寸'}
          </option>
          <option value="ratio">{protocol === 'images' ? '按横竖匹配尺寸' : '按画幅传尺寸'}</option>
        </select>
      </div>
      {gateway && (
        <div className="image-api-params">
          <div className="row wrap">
            <label className="row">
              分辨率参数
              <select
                aria-label="分辨率参数"
                value={resolutionField ?? ''}
                onChange={(e) => {
                  const field = (e.target.value || undefined) as CustomImageSettings['resolutionField']
                  update({
                    resolutionField: field,
                    resolution: field ? resolution || '1K' : undefined,
                    size: field === 'size' ? 'auto' : size,
                  })
                }}
              >
                <option value="">不发送</option>
                <option value="resolution">resolution</option>
                <option value="quality">quality</option>
                <option value="size">size</option>
              </select>
            </label>
            {resolutionField && (
              <select
                aria-label="图片接口分辨率"
                value={resolution}
                onChange={(e) => update({ resolution: e.target.value as CustomImageSettings['resolution'] })}
              >
                {['1K', '2K', '4K'].map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            )}
            {references && (
              <label className="row">
                参考图参数
                <select
                  aria-label="参考图参数"
                  value={settings.referenceField || 'image_urls'}
                  onChange={(e) =>
                    update({ referenceField: e.target.value as CustomImageSettings['referenceField'] })
                  }
                >
                  <option value="image_urls">image_urls</option>
                  <option value="image">image</option>
                </select>
              </label>
            )}
          </div>
          <div className="row wrap">
            <label className="row">
              <input
                type="checkbox"
                checked={!!settings.omitCount}
                onChange={(e) => update({ omitCount: e.target.checked })}
              />
              省略图片数量 n
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={!!settings.disableWatermark}
                onChange={(e) => update({ disableWatermark: e.target.checked })}
              />
              请求关闭水印
            </label>
          </div>
        </div>
      )}
      <small>
        {references
          ? (gateway
              ? '生成前会通过 /images/references 上传参考图，再提交图片链接。'
              : protocol === 'images'
                ? '有参考图时改用 /images/edits，需支持图片编辑。'
                : '参考图随提示词一同发送。') + '最多发送风格图和一张同名角色图。'
          : '只发送图片提示词。'}
        地址和模型保存在本机，密钥退出后清除。生成可能收费。
      </small>
      {base && <small className="image-api-path">生图地址　{base.url + suffix}</small>}
      <div className="row wrap">
        <button type="button" className="btn" onClick={discover}>
          <RefreshCw size={14} />
          {testing ? '正在读取…' : '测试连接'}
        </button>
        <small aria-live="polite">
          {found
            ? '读取到 ' +
              found.count +
              ' 个模型。' +
              (found.models.includes(model.trim()) ? '列表包含该 ID。' : '请核对图片权限，也可手填 ID。')
            : '仅读取模型列表。服务不支持时可直接填写 ID 并保存。'}
        </small>
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="row spread wrap">
        <button
          type="button"
          className="btn"
          onClick={() => {
            change(null)
            setFound(undefined)
            setError('')
          }}
        >
          清空图片接入
        </button>
        <button type="submit" className="primary">
          保存并返回
        </button>
      </div>
    </div>
  )
}
