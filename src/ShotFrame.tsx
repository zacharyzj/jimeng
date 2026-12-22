import { useEffect, useRef, useState } from 'react'
import { api, message } from './api.ts'
import { assetsForShot } from './skills.ts'
import type { Project, Shot } from './types.ts'
import { Modal, RenderTime } from './ui.tsx'
import { comfyImageTimeout } from './timeouts.ts'
import { mediaRefs } from './generate.ts'
import { readReference } from './importFiles.ts'
import './sound.css'

export function ShotFrame({
  p,
  shot,
  save,
  close,
}: {
  p: Project
  shot: Shot
  save: (image?: string) => void
  close: () => void
}) {
  const available = p.assets.filter((a) => a.image)
  const suggested = assetsForShot(p, shot).filter((a) => a.image)
  const [actor, selectActor] = useState(suggested.find((a) => a.kind === 'character')?.id || '')
  const [background, selectScene] = useState(suggested.find((a) => a.kind === 'scene')?.id || '')
  const [description, describe] = useState(
    [shot.scene, shot.description, shot.camera, p.style.prompt].filter(Boolean).join('。'),
  )
  const [image, setImage] = useState(shot.firstFrame)
  const [error, fail] = useState('')
  const [since, setSince] = useState<number>()
  const busy = since !== undefined
  const job = useRef<AbortController>(null)
  useEffect(() => () => job.current?.abort(), [])
  async function compose() {
    if (job.current) return
    const task = new AbortController()
    job.current = task
    setSince(Date.now())
    fail('')
    try {
      const picked = [actor, background].map((id) => available.find((a) => a.id === id)).filter((a) => !!a)
      const refs = await mediaRefs(picked.map((a) => ({ name: a.name, type: 'image', data: a.image! })))
      const prompt = [
        ...picked.map(
          (a, i) =>
            '图' + (i + 1) + (a.kind === 'scene' ? '提供场景环境' : '提供角色长相与衣着') + '，' + a.name,
        ),
        description,
        '生成单幅电影镜头。仅呈现故事中的人物，不出现排版、三视图、文字或水印。',
      ].join('。')
      const data = await api<string>(
        'image',
        { provider: 'comfyui', model: 'flux-2-klein-4b', prompt, refs, ratio: p.ratio },
        task.signal,
      )
      if (!data.startsWith('data:image/png;base64,')) throw Error('没有收到首帧图片。')
      if (!task.signal.aborted) setImage(data)
    } catch (e) {
      if (!task.signal.aborted) fail(message(e))
    } finally {
      setSince(undefined)
      job.current = null
    }
  }
  return (
    <Modal title="镜头首帧" wide close={close}>
      <div className="snd">
        <small>
          可上传图片，也可用本机 FLUX.2 Klein 4B 将角色和场景合成到同一画面。应用后下次用 Wan
          生成视频会优先采用这张图，已有视频保留。
        </small>
        <fieldset disabled={busy}>
          <legend>首帧参考</legend>
          <div className="snd-row">
            <select aria-label="首帧角色" value={actor} onChange={(e) => selectActor(e.target.value)}>
              <option value="">不指定角色</option>
              {available
                .filter((a) => a.kind === 'character')
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} {a.variant}
                  </option>
                ))}
            </select>
            <select aria-label="首帧场景" value={background} onChange={(e) => selectScene(e.target.value)}>
              <option value="">不指定场景</option>
              {available
                .filter((a) => a.kind === 'scene')
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} {a.variant}
                  </option>
                ))}
            </select>
          </div>
          <textarea
            aria-label="首帧描述"
            rows={3}
            value={description}
            onChange={(e) => describe(e.target.value)}
          />
          <div className="snd-row">
            <button className="pr-btn" disabled={!description.trim()} onClick={() => void compose()}>
              {busy ? '正在本机生成…' : '本机合成首帧'}
            </button>
            <label className="pr-btn">
              上传首帧
              <input
                type="file"
                hidden
                accept="image/png,image/jpeg,image/webp"
                onChange={async (e) => {
                  const file = e.currentTarget.files?.[0]
                  if (!file) return
                  e.currentTarget.value = ''
                  try {
                    const ref = await readReference(file)
                    if (ref.type !== 'image') throw Error('请上传图片。')
                    const img = new Image()
                    img.src = ref.data
                    await img.decode()
                    setImage(ref.data)
                    fail('')
                  } catch {
                    fail('无法读取首帧，请选择 PNG、JPEG 或 WebP 图片。')
                  }
                }}
              />
            </label>
          </div>
        </fieldset>
        {busy && (
          <div className="snd-row">
            <RenderTime since={since} service="本机 ComfyUI" minutes={comfyImageTimeout} queued />
            <button className="pr-btn" onClick={() => job.current?.abort()}>
              停止合成
            </button>
          </div>
        )}
        {image && <img className="pr-large" style={{ maxHeight: '32vh' }} src={image} alt="镜头首帧预览" />}
        {error && <small className="warn">{error}</small>}
        <div className="snd-row">
          {image && (
            <a className="pr-btn" download="镜头首帧" href={image}>
              下载首帧
            </a>
          )}
          {shot.firstFrame && (
            <button disabled={busy} className="pr-btn" onClick={() => save()}>
              恢复自动选择
            </button>
          )}
          <button className="pr-btn pr-main pr-end" disabled={busy || !image} onClick={() => save(image)}>
            应用首帧
          </button>
        </div>
      </div>
    </Modal>
  )
}
