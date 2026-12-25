import { useEffect, useState } from 'react'
import { AudioLines, Check, Link2Off, RefreshCw, Upload } from 'lucide-react'
import type { Project } from './types.ts'
import { api, message } from './api.ts'
import { Modal, useMediaUrl } from './ui.tsx'
import { voiceCatalog } from './voiceCatalog.ts'
import { voices } from './sound.ts'
import {
  characterVoice,
  readReferenceVoice,
  voiceActingLimit,
  voiceChange,
  voiceKey,
  voiceLabel,
  uploadedVoices,
  matchingVoices,
  type LibraryVoice,
  type CharacterVoice,
} from './characterVoice.ts'
import './characterVoice.css'

const engines = {
  speech: ['千问预置配音', 'npm run local:speech'],
  clone: ['参考音配音', 'npm run local:speech -- setup --part clone'],
  kokoro: ['Kokoro 配音', 'npm run local:kokoro'],
  instructed: ['千问 1.7B 配音', 'npm run local:speech -- setup --part instructed'],
  design: ['千问 VoiceDesign', 'npm run local:speech -- setup --part design'],
}
type Status = Partial<Record<keyof typeof engines, { ready: boolean; detail: string }>>
type Props = {
  project: Project
  initialName: string
  close: () => void
  update: (patch: Partial<Project>) => void
  busy: boolean
}

export function CharacterVoiceDialog({ project, initialName, close, update, busy }: Props) {
  const [name, select] = useState(initialName)
  const [status, setStatus] = useState<Status>()
  const [request, refresh] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    setStatus(undefined)
    api<Status>('sound-status', {}, c.signal)
      .then(setStatus)
      .catch(() => {
        if (!c.signal.aborted) setStatus({})
      })
    return () => c.abort()
  }, [request])
  const cast = new Map<string, { name: string; count: number }>()
  for (const asset of project.assets) {
    if (asset.kind !== 'character' || !asset.name.trim()) continue
    const key = voiceKey(asset.name)
    const found = cast.get(key)
    if (found) found.count++
    else cast.set(key, { name: asset.name.trim(), count: 1 })
  }
  // Keep old bindings reachable for removal when a character has since been deleted.
  for (const key of Object.keys(project.characterVoices ?? {})) {
    if (!cast.has(key)) cast.set(key, { name: key, count: 0 })
  }
  const key = voiceKey(name)
  const current = characterVoice(project, key)
  return (
    <Modal title="角色音色" close={close}>
      <div className="cv-dialog">
        <label className="cv-field">
          选择角色
          <select aria-label="选择角色音色的角色" value={key} onChange={(e) => select(e.target.value)}>
            {[...cast].map(([k, entry]) => (
              <option key={k} value={k}>
                {entry.name} · {entry.count ? entry.count + ' 个造型' : '已移除角色'}
              </option>
            ))}
          </select>
        </label>
        <div className="cv-current">
          <AudioLines />
          <span>当前音色 · {voiceLabel(current)}</span>
        </div>
        <Editor
          key={key}
          current={current}
          catalog={[...voiceCatalog, ...uploadedVoices(project)]}
          status={status}
          refresh={() => refresh((n) => n + 1)}
          busy={busy}
          removed={!cast.get(key)?.count}
          save={(voice) => {
            update(voiceChange(project, key, voice))
            close()
          }}
        />
      </div>
    </Modal>
  )
}

type EditorProps = {
  current?: CharacterVoice
  catalog: LibraryVoice[]
  status?: Status
  refresh: () => void
  busy: boolean
  removed: boolean
  save: (v?: CharacterVoice) => void
}

const languages = ['中文', '英文', '日语', '韩语']
const genders = ['女声', '男声']
function Filter({
  label,
  placeholder,
  options,
  value,
  set,
}: {
  label: string
  placeholder: string
  options: string[]
  value: string
  set: (value: string) => void
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{placeholder}</option>
      {options.map((o) => (
        <option key={o} value={o}>
          {o === '千问' ? '千问预设' : o === 'Kokoro' ? 'Kokoro 开源库' : o}
        </option>
      ))}
    </select>
  )
}
function Editor({ current, catalog, status, refresh, busy, removed, save }: EditorProps) {
  const prior = current?.kind === 'reference' ? current : undefined
  const [reference, showReference] = useState(!!prior)
  const [preset, choose] = useState<string>(
    current?.kind === 'preset' ? current.voice : prior ? 'upload:' + prior.id : 'Vivian',
  )
  const priorActing = current?.kind === 'preset' ? (current.acting ?? '') : ''
  const [acting, setActing] = useState(priorActing)
  const priorDesign = current?.kind === 'preset' && !!current.design
  const [design, setDesign] = useState(priorDesign)
  const [term, search] = useState('')
  const [source, filterSource] = useState('')
  const [gender, filterGender] = useState('')
  const [language, filterLanguage] = useState('')
  const matches = matchingVoices(catalog, { term, source, gender, language })
  const entry = matches.find((v) => v.id === preset) ?? matches[0]
  const [label, nameUpload] = useState(prior?.label ?? '')
  const [uploadGender, setGender] = useState(prior?.gender ?? '')
  const [uploadLanguage, setLanguage] = useState(prior?.language ?? '')
  const [audio, setAudio] = useState<Blob | undefined>(prior?.audio)
  const [text, write] = useState(prior?.text ?? '')
  const [consent, confirmRights] = useState(!!prior)
  const [loading, setLoading] = useState(false)
  const [error, fail] = useState('')
  const [broken, report] = useState('')
  const [reuse, authorizeReuse] = useState('')
  const selected = reference ? undefined : entry?.reference
  const local = reference || !!selected
  const qwen = !local && entry?.source === '千问'
  const designing = qwen && design
  const missingDescription = designing && !acting.trim()
  const localUrl = useMediaUrl(reference ? audio : selected?.audio)
  const url = local ? localUrl : designing ? undefined : entry?.preview
  const previewError =
    broken && broken === url ? (local ? '录音播放失败，请换一段录音。' : '本机缺少此音色的试听样音。') : ''
  const qwenEngine = designing ? 'design' : acting.trim() ? 'instructed' : 'speech'
  const engine = local ? 'clone' : qwen ? qwenEngine : 'kokoro'
  const ready = status?.[engine]?.ready
  const [engineLabel, command] = engines[engine]
  const actingChanged = qwen && (acting.trim() !== priorActing || design !== priorDesign)
  const changed = reference
    ? audio &&
      consent &&
      (audio !== prior?.audio ||
        text.trim() !== prior?.text ||
        label.trim() !== (prior?.label ?? '') ||
        uploadGender !== (prior?.gender ?? '') ||
        uploadLanguage !== (prior?.language ?? ''))
    : selected
      ? selected.id !== prior?.id && reuse === selected.id
      : entry && (current?.kind !== 'preset' || current.voice !== entry.id || actingChanged)
  async function load(file?: File) {
    if (!file) return
    fail('')
    report('')
    setLoading(true)
    try {
      setAudio(await readReferenceVoice(file))
      confirmRights(false)
      write('')
    } catch (e) {
      fail(message(e))
    } finally {
      setLoading(false)
    }
  }
  function tab(useReference: boolean) {
    showReference(useReference)
    report('')
    fail('')
  }
  function bind() {
    if (reference) {
      if (audio && consent)
        save({
          kind: 'reference',
          id: crypto.randomUUID(),
          text: text.trim(),
          audio,
          authorized: true,
          label: label.trim(),
          gender: uploadGender,
          language: uploadLanguage,
        })
    } else if (selected) {
      if (reuse === selected.id) save({ ...selected, id: crypto.randomUUID() })
    } else if (entry && Object.hasOwn(voices, entry.id))
      save({ kind: 'preset', voice: entry.id, acting, design: designing })
  }
  return (
    <>
      <div className="cv-tabs">
        <button type="button" aria-pressed={!reference} onClick={() => tab(false)}>
          音色库
        </button>
        <button type="button" aria-pressed={reference} onClick={() => tab(true)}>
          本机参考音
        </button>
      </div>
      {reference ? (
        <div className="cv-reference">
          <label className="pr-btn">
            <Upload />
            {loading ? '正在读取…' : audio ? '更换录音' : '选择录音'}
            <input
              type="file"
              aria-label="上传参考音频"
              disabled={loading}
              accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.webm"
              onChange={(e) => {
                void load(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
          <small>3 至 20 秒单人干声，尽量避开音乐和回声。仅保存在本机项目中。</small>
        </div>
      ) : (
        <div className="cv-library">
          <input
            type="search"
            aria-label="搜索音色"
            value={term}
            placeholder="搜索名称，如苏瑶、Ryan"
            onChange={(e) => search(e.target.value)}
          />
          <div className="cv-filters">
            <Filter
              label="音色语言"
              placeholder="全部语言"
              options={languages}
              value={language}
              set={filterLanguage}
            />
            <Filter
              label="音色性别"
              placeholder="全部声线"
              options={genders}
              value={gender}
              set={filterGender}
            />
            <Filter
              label="音色来源"
              placeholder="全部来源"
              options={['千问', 'Kokoro', '本机上传']}
              value={source}
              set={filterSource}
            />
          </div>
          {entry ? (
            <label className="cv-field">
              {designing ? '关闭 VoiceDesign 后使用的预设' : '选择音色'} · {matches.length} 个
              <select aria-label="选择音色" value={entry.id} onChange={(e) => choose(e.target.value)}>
                {matches.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label} · {v.source}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="cv-empty">
              <small>
                {source === '本机上传'
                  ? '没有匹配的录音。请先在「本机参考音」绑定录音。'
                  : '没有符合条件的音色。'}
              </small>
              <button
                className="pr-btn"
                onClick={() => {
                  filterSource('')
                  filterLanguage('')
                  filterGender('')
                  search('')
                }}
              >
                清空筛选
              </button>
            </div>
          )}
          {selected && selected.id !== prior?.id && (
            <label className="cv-consent">
              <input
                type="checkbox"
                checked={reuse === selected.id}
                onChange={(e) => authorizeReuse(e.target.checked ? selected.id : '')}
              />
              我确认有权将此录音用于当前角色。
            </label>
          )}
        </div>
      )}
      {url && (
        <div className="cv-audition">
          <small>
            {local ? '试听录音 · 单声道 24 kHz' : '试听 · ' + entry?.language + ' · ' + entry?.gender}
          </small>
          <audio
            key={url}
            aria-label={local ? '试听参考音频' : '试听预置音色'}
            src={url}
            controls
            preload="metadata"
            onError={() => report(url)}
          />
        </div>
      )}
      {qwen && (
        <div className="cv-field">
          <label className="cv-field">
            <span className="cv-acting-label">
              声线设定{designing ? '（必填）' : '（选填）'}
              <small>
                {acting.length} / {voiceActingLimit}
              </small>
            </span>
            <textarea
              aria-label="声线设定"
              required={designing}
              value={acting}
              rows={2}
              maxLength={voiceActingLimit}
              placeholder="例如，年近六旬的老嬷嬷，嗓音偏低、略沙哑，沉稳有威严"
              onChange={(e) => setActing(e.target.value)}
            />
          </label>
          <label className="cv-consent">
            <input type="checkbox" checked={design} onChange={(e) => setDesign(e.target.checked)} />
            用千问 VoiceDesign 按描述设计音色
          </label>
          <small className={missingDescription ? 'warn' : undefined}>
            {missingDescription
              ? '请填写声线设定，描述角色的年龄、音高和嗓音特点。'
              : designing
                ? 'Qwen3-TTS 1.7B VoiceDesign 将按描述替代预设音色，实际效果以生成的配音为准。'
                : '仅在导演用 Qwen3-TTS 1.7B 配音时生效。试听播放预设原声。'}
          </small>
        </div>
      )}
      {(error || previewError) && (
        <small className="warn" role="alert">
          {error || previewError}
        </small>
      )}
      {reference && (
        <>
          <div className="cv-upload">
            <input
              aria-label="录音名称"
              placeholder="录音名称（选填）"
              value={label}
              maxLength={30}
              onChange={(e) => nameUpload(e.target.value)}
            />
            <Filter
              label="录音语言"
              placeholder="语言"
              options={languages}
              value={uploadLanguage}
              set={setLanguage}
            />
            <Filter
              label="录音性别"
              placeholder="声线"
              options={genders}
              value={uploadGender}
              set={setGender}
            />
          </div>
          <label className="cv-field">
            录音原文（选填）
            <textarea
              rows={2}
              maxLength={300}
              placeholder="按录音内容逐字填写，保持语种和标点一致"
              value={text}
              onChange={(e) => write(e.target.value)}
            />
          </label>
          <label className="cv-consent">
            <input
              type="checkbox"
              disabled={!audio || loading}
              checked={consent}
              onChange={(e) => confirmRights(e.target.checked)}
            />
            我确认这是本人声音，或已获得本人授权用于配音。
          </label>
        </>
      )}
      {(reference || entry) && (
        <div className="cv-status">
          <small>
            {!status ? (
              '正在检查本机配音组件…'
            ) : ready ? (
              <>
                <Check /> {engineLabel}已就绪
              </>
            ) : (
              <>
                可先绑定。配音前请在本机组件目录运行 <code>{command}</code>
              </>
            )}
          </small>
          <button
            className="pr-icon"
            disabled={!status}
            title="刷新配音组件"
            aria-label="刷新配音组件"
            onClick={refresh}
          >
            <RefreshCw />
          </button>
        </div>
      )}
      <small>同一角色的所有造型共用音色。已有配音保留，重新配音时使用新设置。</small>
      <div className="cv-actions">
        {current && (
          <button
            className="pr-btn"
            disabled={busy || loading}
            onClick={() => {
              if (!prior || confirm('解除绑定并从项目中移除这段参考录音？已生成的配音将保留。')) save()
            }}
          >
            <Link2Off />
            解除绑定
          </button>
        )}
        <button
          className="pr-btn pr-main pr-end"
          disabled={busy || loading || !changed || removed || !!error || missingDescription}
          onClick={bind}
        >
          {current ? '更新音色' : '绑定音色'}
        </button>
      </div>
    </>
  )
}
