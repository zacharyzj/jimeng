import { useEffect, useRef, useState } from 'react'
import { Modal, useMediaUrl } from './ui.tsx'
import type { Shot } from './types.ts'
import { continuityFrames, hasVisibleSpeech, previousMotion, soundIssue, speechInput } from './wanSound.ts'
import { measureVoice, stampVoice } from './shotTimeline.ts'
import { removeLipSync } from './sound.ts'
import { parseDialogue } from './voiceTurns.ts'
import { skeletonSequence } from './wanPose.ts'
import { sampleVideo } from './wanFrames.ts'
import { message } from './api.ts'

export function WanSoundPanel({
  shot,
  prev,
  ratio,
  save,
  close,
}: {
  shot: Shot
  prev?: Shot
  ratio: string
  save: (shot: Shot) => void
  close: () => void
}) {
  const [options, set] = useState<NonNullable<Shot['s2v']>>(shot.s2v ?? {})
  const [recording, upload] = useState<Shot['dubbing']>()
  const audio = recording?.audio
  const [error, fail] = useState('')
  const [busy, loading] = useState(false)
  const job = useRef<AbortController | null>(null)
  useEffect(() => () => job.current?.abort(), [])
  const speech = useMediaUrl(audio ?? shot.dubbing?.audio)
  const pose = useMediaUrl(options.pose)
  const draft = { ...shot, s2v: options, dubbing: recording ?? shot.dubbing }
  const prior = previousMotion(draft, prev)
  const visible = hasVisibleSpeech(draft)
  const blocked =
    soundIssue(draft, ratio) ||
    (options.continuity === 'previous' && !prior ? '上一镜缺少可用原片，请先生成前镜。' : '')
  async function ingest(file: Blob, voice: boolean, hideEyeEars = options.hideEyeEars ?? false) {
    const ctrl = new AbortController()
    job.current = ctrl
    loading(true)
    fail('')
    try {
      if (!file.size || file.size > (voice ? 12 : 36) * 1024 ** 2)
        throw Error(voice ? '请选择 12 MB 以内的音频。' : '请选择 36 MB 以内的动作文件。')
      if (!Number.isInteger(shot.seconds) || shot.seconds < 3 || shot.seconds > 5)
        throw Error('请先将镜头设为 3 至 5 秒。')
      if (voice) {
        const wav = await speechInput(file, shot.seconds)
        ctrl.signal.throwIfAborted()
        const take = stampVoice(shot, {
          audio: wav,
          upload: file,
          voice: '上传对白',
          text: shot.dialogue,
          manualVoice: true,
          narration: parseDialogue(shot.dialogue, shot.characters).some((line) => line.offscreen),
        })
        upload(await measureVoice(shot, take, ctrl.signal))
      } else {
        const json = file === options.poseSource || (file instanceof File && /\.json$/i.test(file.name))
        const skeleton = json
          ? await skeletonSequence(
              JSON.parse(await file.text()),
              ratio,
              shot.seconds,
              ctrl.signal,
              hideEyeEars,
            )
          : await sampleVideo(file, ratio, shot.seconds, false, ctrl.signal)
        ctrl.signal.throwIfAborted()
        set({
          ...options,
          pose: skeleton,
          poseSeconds: shot.seconds,
          poseRatio: ratio,
          poseSource: json ? file : undefined,
          hideEyeEars: json && hideEyeEars,
        })
      }
    } catch (e) {
      if (!ctrl.signal.aborted) fail(e instanceof SyntaxError ? '骨骼 JSON 格式无效。' : message(e))
    } finally {
      if (!ctrl.signal.aborted) loading(false)
    }
  }
  function commit() {
    const next: Shot = { ...draft }
    if (recording) {
      Object.assign(next, removeLipSync(shot), { dubbing: recording })
      if (shot.video) next.videoOutdated = true
    }
    save(next)
  }
  return (
    <Modal title="音频与骨骼控制" wide close={close}>
      <div className="snd">
        <small>Wan 2.2 S2V · 仅本镜 · {shot.seconds} 秒 · 16 fps。控制数据只发送给本机 ComfyUI。</small>
        <fieldset disabled={busy}>
          <legend>对白驱动</legend>
          <div className="snd-row">
            <label className="pr-btn">
              导入对白
              <input
                hidden
                type="file"
                accept="audio/wav,audio/mpeg,audio/mp4,audio/ogg,audio/webm"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void ingest(f, true)
                }}
              />
            </label>
            {audio && (
              <button className="pr-btn" onClick={() => upload(undefined)}>
                撤销导入
              </button>
            )}
            {speech && <audio controls src={speech} style={{ maxWidth: '100%' }} />}
          </div>
          <small>
            {audio
              ? visible
                ? '应用后会替换本镜配音和旧口型结果，保留原视频。'
                : '录音包含画外音，仅参加混音。要单独驱动画内说话人，请使用分段配音。'
              : visible
                ? '自动读取本镜配音，按原时间保留停顿。'
                : speech
                  ? '画外音只参加混音，不驱动嘴部。'
                  : '尚无对白。可以先配音、导入人声或仅使用姿态。'}
          </small>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>骨骼动作</legend>
          <div className="snd-row">
            <label className="pr-btn">
              导入骨骼
              <input
                type="file"
                hidden
                accept=".json,video/mp4,video/webm"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void ingest(f, false)
                }}
              />
            </label>
            {pose && (
              <button
                className="pr-btn"
                onClick={() =>
                  set({
                    ...options,
                    pose: undefined,
                    poseSource: undefined,
                    hideEyeEars: undefined,
                    poseSeconds: undefined,
                    poseRatio: undefined,
                    poseStrength: 0,
                  })
                }
              >
                移除骨骼
              </button>
            )}
            {pose && <img style={{ height: 130, maxWidth: '100%' }} src={pose} alt="骨骼时序预览" />}
            {options.poseSource && (
              <label>
                <input
                  type="checkbox"
                  checked={!!options.hideEyeEars}
                  onChange={(e) => void ingest(options.poseSource!, false, e.target.checked)}
                />
                隐藏眼耳关键点与连线
              </label>
            )}
          </div>
          <small>
            支持 OpenPose JSON（18 或 25 个关节），或黑底彩色骨骼
            MP4、WebM。按本镜时长等比重采样。请先将实拍视频转成骨骼图。
          </small>
        </fieldset>
        <fieldset disabled={busy}>
          <legend>镜头衔接与权重</legend>
          <div className="snd-row">
            <label>
              前镜动作{' '}
              <select
                value={options.continuity ?? 'auto'}
                onChange={(e) => set({ ...options, continuity: e.target.value as typeof options.continuity })}
              >
                <option value="auto">自动 · 同场同角色</option>
                <option value="previous">接续上一镜</option>
                <option value="off">独立镜头</option>
              </select>
            </label>
            <label>
              接续长度{' '}
              <select
                value={options.tailFrames ?? 'auto'}
                disabled={options.continuity === 'off'}
                onChange={(e) =>
                  set({
                    ...options,
                    tailFrames: e.target.value === 'auto' ? undefined : e.target.value === '5' ? 5 : 13,
                  })
                }
              >
                <option value="auto">按动作与对白自动选</option>
                <option value="5">5 帧 · 约 0.31 秒</option>
                <option value="13">13 帧 · 约 0.81 秒</option>
              </select>
            </label>
            <small>
              {prior
                ? '使用前镜' +
                  (prev?.video !== prior ? '已通过版本' : '') +
                  '末尾 ' +
                  continuityFrames(draft, prev) +
                  ' 帧。'
                : '不传前镜。'}
            </small>
          </div>
          <div className="snd-row">
            <label>
              语音变化{' '}
              <select
                disabled={!visible}
                value={options.speechStrength ?? 0}
                onChange={(e) => set({ ...options, speechStrength: Number(e.target.value) })}
              >
                <option value="-1">平缓 · −12%</option>
                <option value="0">原始</option>
                <option value="1">突出 · +12%</option>
              </select>
            </label>
            <label>
              骨骼权重{' '}
              <select
                disabled={!pose}
                value={options.poseStrength ?? 0}
                onChange={(e) => set({ ...options, poseStrength: Number(e.target.value) })}
              >
                <option value="-0.75">85%</option>
                <option value="0">原始 · 100%</option>
                <option value="0.75">115%</option>
              </select>
            </label>
          </div>
          <small>
            仅调整 S2V 声音卷积核的时间变化和骨骼投影权重，不改变音高或播放速度。卡通或多人镜头仍需检查口型。
          </small>
        </fieldset>
        {(error || blocked) && <small className="warn">{error || blocked}</small>}
        <div className="snd-row">
          <button className="pr-btn" onClick={close}>
            取消
          </button>
          <button className="pr-btn pr-main pr-end" disabled={busy || !!blocked} onClick={commit}>
            {busy ? '正在读取…' : audio ? '应用并使用上传的对白' : '应用控制'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
