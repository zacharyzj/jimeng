import { useEffect, useRef, useState } from 'react'
import { message } from './api.ts'
import { frameDescription, framePrompt } from './autoFrame.ts'
import { videoContext } from './shotDesign.ts'
import type { Project, Shot } from './types.ts'
import { Modal, RenderTime } from './ui.tsx'
import { comfyImageTimeout } from './timeouts.ts'
import { composeFrame } from './generate.ts'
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
  const context = videoContext(p, shot, undefined, '')
  const suggested = context.designs.filter((a) => a.image && !a.imageOutdated)
  const [actor, selectActor] = useState(suggested.find((a) => a.kind === 'character')?.id || '')
  const [background, selectScene] = useState(suggested.find((a) => a.kind === 'scene')?.id || '')
  const [description, describe] = useState(() => frameDescription(p, context.shot))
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
      const data = await composeFrame(p, framePrompt(description, picked), picked, task.signal)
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
          可上传图片，或用本机 FLUX.2 Klein 4B 合成首帧。Wan 和自定义 API
          图生视频会使用指定首帧，已有视频保留。
          恢复自动选择会移除指定首帧，可在分镜中重新补图。文生视频不会发送图片。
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
