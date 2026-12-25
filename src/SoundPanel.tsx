import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Mic, Music, AudioLines, SlidersHorizontal } from 'lucide-react'
import { api, message } from './api.ts'
import type { Episode, Shot, Project } from './types.ts'
import { castVoices, initialVoice, speechRequest, voiceVersion } from './dubbingVoice.ts'
import { readDataURL } from './importFiles.ts'
import { useMediaUrl, Modal, RenderTime } from './ui.tsx'
import { LipCalibration, LipPreview, MouthPicker } from './MouthPicker.tsx'
import { DialogueEditor, useDialogue, voiceIssue } from './DialoguePanel.tsx'
import { identifySpeakers, resolveSpeakers } from './faceMatch.ts'
import { labels } from './project.ts'
import { canReview } from './videoReview.ts'
import { inspectVideo } from './videoQuality.ts'
import { attributeLines, auditSync } from './directorReview.ts'
import { AuditLines, TimingLines } from './ShotAudit.tsx'
import { calibrateShot } from './lipTiming.ts'
import { actDialogue, deliveryFor, deliveries, spokenText, type DeliveryChoice } from './performance.ts'
import {
  measureVoice,
  performanceChanged,
  prepareVoiceForVideo,
  scriptChanged,
  stampVoice,
  uploadedVoice,
  voiceIssue as recordingIssue,
} from './shotTimeline.ts'
import { dubTurns, labelledDialogue, parseDialogue } from './voiceTurns.ts'
import { performShot, prepareEpisodeVoices, targetsForVoices } from './voiceFirst.ts'
import { paceLock } from './voicePacing.ts'
import { AmbiencePanel } from './AmbiencePanel.tsx'
import { SubtitlesPanel } from './SubtitlesPanel.tsx'
import { addAmbience } from './shotAmbience.ts'
import { voiceCatalog } from './voiceCatalog.ts'
import { clipDuration, subtitleFor } from './subtitles.ts'
import {
  changePost,
  cleanEnhancement,
  faceStrength,
  faceSummary,
  lipDraft,
  lipModels,
  lipSettings,
  lipSummary,
  offscreen,
  postInput,
  postSettings,
  postSummary,
  removeLipSync,
  skippedFaceRepair,
  syncEnhancement,
  timingInput,
  type Effects,
  type PostVideo,
  type ProcessedShot,
  type SoundTool,
  type SoundStatus,
} from './sound.ts'
import { musicTimeout, speechTimeout, syncTimeout, postprocessTimeout } from './timeouts.ts'
import './sound.css'

type Panel = 'sound' | 'post'
type Props = {
  project: Project
  initialPanel: Panel
  episode: Episode
  shot: Shot
  commit: (patch: Partial<Episode>) => void
  close: () => void
}
const names = { speech: 'Qwen3-TTS', sync: 'MuseTalk', music: 'ACE-Step', postprocess: '本镜后期' }
const limits = {
  speech: speechTimeout,
  sync: syncTimeout,
  music: musicTimeout,
  postprocess: postprocessTimeout,
}
const tasks = { speech: '生成配音', sync: '同步口型', music: '生成音乐', postprocess: '处理本镜' }
const controls = { speech: Mic, sync: AudioLines, music: Music, postprocess: SlidersHorizontal }
const keepOption = ['restoreFaces', 'KEEP 人脸修复', '多人跟踪 · 局部修复'] as const
const options = [
  keepOption,
  ['deflicker', '减闪', '平滑明暗跳变'],
  ['interpolate', '2× 补帧', 'RIFE · 保持时长'],
  ['upscale', '2× 超分辨率', 'Real-ESRGAN · 宽高翻倍'],
] as const

function asVideoData(clip: Blob) {
  // Strip the optional MediaRecorder codecs parameter for the local media endpoint.
  return readDataURL(clip.slice(0, clip.size, clip.type.split(';')[0]))
}
export function SoundPanel({ project, initialPanel, episode, shot, commit, close }: Props) {
  const [panel, open] = useState(initialPanel)
  const [status, setStatus] = useState<SoundStatus>()
  const [effects, choose] = useState<Effects>(() => postSettings(shot.processed))
  const [before, compare] = useState(false)
  const selected = options.filter(([key]) => effects[key])
  const canProcess =
    !!shot.video && selected.length > 0 && selected.every(([key]) => status?.postprocess?.[key])
  const changedScript = scriptChanged(shot)
  const changedTone = performanceChanged(shot)
  const oldRecording = recordingIssue(project, shot)
  const imported = shot.dubbing && uploadedVoice(shot.dubbing)
  const edited = changedScript || imported ? { ...shot, dubbing: undefined } : shot
  const [text, setText] = useState(edited.dubbing?.text ?? subtitleFor(edited).text)
  const [delivery, selectDelivery] = useState<DeliveryChoice>(
    changedTone ? 'auto' : (shot.dubbing?.delivery ?? 'auto'),
  )
  const [wantDirection, setDirection] = useState(true)
  const [followVoice, setFollowVoice] = useState(true)
  const [continuous, setContinuous] = useState(true)
  const [wantAlignment, setAlignment] = useState(true)
  const [autoTiming, setAutoTiming] = useState(shot.autoTiming !== false)
  const calibrated = useMediaUrl(shot.timing?.video)
  const uncalibrated = useMediaUrl(shot.timing?.video ? timingInput(shot) : undefined)
  const cast = castVoices(project)
  const [voice, setVoice] = useState(() => initialVoice(edited, cast))
  const profile = cast.get(voice)?.profile
  const reference = profile?.kind === 'reference' ? profile : undefined
  const previewUrl = useMediaUrl(reference?.audio)
  const preset = profile?.kind === 'preset' ? profile.voice : voice
  const selectedPreset = voiceCatalog.find((item) => item.id === preset)
  const [multi, setMulti] = useState(() => {
    if (edited.dubbing || (!changedScript && shot.synced)) return !!edited.dubbing?.dialogue
    const lines = parseDialogue(shot.dialogue, shot.characters)
    return lines.length > 1 || (shot.characters.length > 1 && lines.some((l) => !l.offscreen))
  })
  const [lip, setLip] = useState(() =>
    lipDraft(shot.lipSync ?? (shot.synced ? { model: 'musetalk' } : undefined)),
  )
  const latent = multi || lip.model === 'latentsync'
  const [useEnhanced, setUseEnhanced] = useState(true)
  const clean = cleanEnhancement(shot)
  const autoEnhance = latent && useEnhanced
  const reusable = syncEnhancement(clean, effects)
  const enhanced = autoEnhance ? reusable : undefined
  const needsPost = autoEnhance && !enhanced
  const postReady =
    status?.postprocess?.interpolate &&
    status.postprocess.upscale &&
    (!effects.deflicker || status.postprocess.deflicker) &&
    (!effects.restoreFaces || status.postprocess.restoreFaces)
  const clipSeconds = enhanced?.seconds || shot.quality?.duration || shot.seconds
  const timing = lipSettings(multi ? { ...lip, model: 'latentsync', start: '', end: '' } : lip, clipSeconds)
  function service(kind: SoundTool) {
    if (kind === 'sync') return lipModels[timing.value.model]
    if (kind === 'speech' && multi) return '分段配音'
    return kind === 'speech' && selectedPreset?.source === 'Kokoro' ? 'Kokoro' : names[kind]
  }
  const [previewing, preview] = useState(false)
  const version = voiceVersion(voice, profile)
  const [narration, narrate] = useState(edited.dubbing?.narration ?? offscreen(shot.dialogue))
  const [manual, setManual] = useState(!!shot.mouth)
  const [mouth, setMouth] = useState(shot.mouth)
  const [progress, showProgress] = useState('')
  const index = episode.shots.indexOf(shot)
  const [prompt, describe] = useState(
    episode.music?.prompt || '舒缓的电影配乐，钢琴与弦乐，克制、温暖，纯音乐，无人声',
  )
  const duration = Math.ceil(episode.shots.reduce((s, item) => s + clipDuration(item), 0))
  const [seconds, durationChange] = useState(Math.max(10, Math.min(120, duration)))
  const [volume, changeVolume] = useState(episode.music?.volume ?? 0.2)
  const [error, fail] = useState('')
  const [notice, note] = useState('')
  const [job, setJob] = useState<{ kind: SoundTool | 'ambience' | 'timing' | 'acting'; since: number }>()
  const busy = job?.kind
  const [refresh, scan] = useState(0)
  const dialogue = useDialogue(shot, cast)
  const design = (key: string) => {
    const v = cast.get(key)?.profile
    return v?.kind === 'preset' && !!v.design
  }
  const designs = multi ? dialogue.voiced.some((l) => design(l.voice)) : design(voice)
  const instructed = designs || (wantDirection && !!status?.instructed?.ready)
  const lock = paceLock(shot) || (episode.subtitles?.shots[shot.id] ? '已有手动字幕' : '')
  const batchCount = targetsForVoices(episode).length
  const voiceError = multi ? voiceIssue(dialogue, cast, status, instructed) : ''
  const directSingle = instructed && !reference && !preset.startsWith('kokoro:')
  const oldTools = multi && status?.latentsync?.ready && !status.latentsync.segmented
  const abort = useRef<AbortController>(null)
  const speech = useMediaUrl(shot.dubbing?.audio)
  const bgm = useMediaUrl(episode.music?.audio)
  const sync = useMediaUrl(shot.synced)
  const source = useMediaUrl(shot.video)
  const result = useMediaUrl(shot.processed?.video)
  const lipSource = enhanced ? result : source
  const syncBefore = shot.lipSync?.afterPost ? result : source
  const postBefore = shot.lipSync?.afterPost ? source : sync || source
  const stale =
    !!oldRecording ||
    (!!shot.dubbing &&
      (multi
        ? dialogue.stale
        : !!shot.dubbing.dialogue ||
          shot.dubbing.text !== spokenText(text).text ||
          shot.dubbing.voice !== voice ||
          (shot.dubbing.voiceVersion ?? shot.dubbing.voice) !== version ||
          shot.dubbing.narration !== narration))
  const [length, measure] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    setStatus(undefined)
    fail('')
    api<SoundStatus>('sound-status', {}, c.signal)
      .then(setStatus)
      .catch((e) => {
        if (!c.signal.aborted) fail(message(e))
      })
    return () => c.abort()
  }, [refresh])
  useEffect(() => () => abort.current?.abort(), [])
  const save = (patch: Partial<Shot>) =>
    commit({ shots: episode.shots.map((s) => (s.id === shot.id ? { ...s, ...patch } : s)) })
  function changeVoice(dubbing?: Shot['dubbing']) {
    save({ dubbing, ...removeLipSync(shot) })
  }
  async function make(kind: SoundTool | 'ambience' | 'timing' | 'acting', batch = false) {
    if (abort.current) return
    const c = new AbortController()
    abort.current = c
    fail('')
    note('')
    setJob({ kind, since: Date.now() })
    const savedShot = shot
    try {
      const shot =
        kind === 'timing' || kind === 'sync'
          ? await prepareVoiceForVideo(project, savedShot, c.signal)
          : savedShot
      if (shot !== savedShot) save(shot)
      async function check(next: Shot) {
        const timing = await calibrateShot(project, episode, index, next, c.signal, {
          manual: !multi && manual ? mouth : undefined,
          progress: showProgress,
          vision: shot.timingVision,
        })
        c.signal.throwIfAborted()
        if (!timing) return
        if ((kind === 'timing' || kind === 'acting') && shot.timing?.video && !timing.video) {
          note(timing.detail + ' 已保留上一次校准片。')
          return
        }
        save({ ...next, timing })
        note(timing.detail)
      }
      async function voiceTake(dub: NonNullable<Shot['dubbing']>, direction = '') {
        if (kind === 'acting' && (oldRecording || imported))
          throw Error(oldRecording || '手工录音不自动修改。')
        const take = await actDialogue(shot, dub, delivery, direction, kind === 'speech')
        const align = wantAlignment && !!status?.align?.ready
        if (align) showProgress('正在对齐台词与发声时间…')
        const dubbing = await measureVoice(shot, stampVoice(shot, take), c.signal, align)
        c.signal.throwIfAborted()
        const next =
          kind === 'acting'
            ? { ...shot, dubbing, timing: shot.timing && { ...shot.timing, embeddedSpeech: false } }
            : { ...shot, dubbing, ...removeLipSync(shot) }
        // Preserve the finished take even if the optional director check is cancelled.
        save(next)
        if (autoTiming && next.video && status?.timing) await check(next)
      }
      if (kind === 'timing') {
        if (oldRecording) throw Error(oldRecording)
        await check(shot)
        return
      }
      if (kind === 'acting') {
        if (shot.dubbing) await voiceTake(shot.dubbing, spokenText(text).note)
        return
      }
      if (kind === 'ambience') {
        const { shots, count } = await addAmbience(
          episode,
          batch ? 'episode' : index,
          c.signal,
          (done, total) => showProgress(`合成环境音 · ${done + 1} / ${total}`),
        )
        c.signal.throwIfAborted()
        commit({ shots })
        note(`已生成 ${count} 个镜头的环境音，将用于连播和导出。`)
        return
      }
      async function decode(url: string) {
        const video = kind === 'sync' || kind === 'postprocess'
        if (!url?.startsWith(video ? 'data:video/mp4;base64,' : 'data:audio/wav;base64,'))
          throw Error('未收到有效的媒体文件。')
        const blob = await (await fetch(url, { signal: c.signal })).blob()
        c.signal.throwIfAborted()
        if (!blob.size) throw Error('收到的媒体文件为空。')
        return blob
      }
      async function processVideo(input: Blob, settings: Effects): Promise<ProcessedShot> {
        const params = postSettings(settings)
        const data = { kind: 'postprocess', ...params, video: await asVideoData(input) }
        const { video, width, height, fps, seconds, faceReport } = await api<PostVideo<string>>(
          'sound',
          data,
          c.signal,
        )
        if (![width, height, fps, seconds].every((n) => Number.isFinite(n) && n > 0))
          throw Error('未收到有效的后期视频参数。')
        return {
          ...params,
          video: await decode(video),
          width,
          height,
          fps,
          seconds,
          ...(params.restoreFaces && faceReport ? { faceReport } : {}),
        }
      }
      if (kind === 'speech' && batch) {
        let adopted = false
        const count = await prepareEpisodeVoices(
          project,
          episode,
          c.signal,
          wantAlignment && !!status?.align?.ready,
          showProgress,
          (shots) => {
            commit({ shots })
            const recorded = shots[index]?.dubbing?.dialogue
            if (!adopted && !savedShot.dubbing && recorded) {
              adopted = true
              dialogue.adopt(recorded)
              setMulti(true)
            }
          },
          continuous,
        )
        note('已完成本集 ' + count + ' 个镜头的配音和时长调整。已有录音和视频已保留。')
        return
      }
      if (kind === 'speech' && (multi ? instructed : directSingle)) {
        if (multi && (dialogue.sourceError || voiceError)) throw Error(dialogue.sourceError || voiceError)
        let source = multi ? dialogue.source : undefined
        let lines = multi
          ? dialogue.voiced
          : [
              {
                name: parseDialogue(shot.dialogue, shot.characters)[0]?.name ?? '',
                text: spokenText(text).text,
                offscreen: narration,
                note: spokenText(text).note || spokenText(shot.dialogue).note,
                voice,
              },
            ]
        if (multi && dialogue.unlabelled) {
          showProgress('导演正在识别台词归属…')
          lines = dialogue.labelTurns(await attributeLines(project, shot, lines, c.signal))
          source = labelledDialogue(lines)
        }
        const next = await performShot(project, shot, {
          lines,
          source,
          delivery,
          signal: c.signal,
          follow: !lock && followVoice,
          continuous,
          align: wantAlignment && !!status?.align?.ready,
          progress: showProgress,
        })
        c.signal.throwIfAborted()
        if (next.dubbing?.dialogue) dialogue.adopt(next.dubbing.dialogue)
        save(next)
        if (autoTiming && next.video && status?.timing) await check(next)
        note(
          next.seconds === shot.seconds
            ? '已按实测发声时间保存配音。'
            : '已按配音将本镜从 ' + shot.seconds + ' 秒调整到 ' + next.seconds + ' 秒。',
        )
        return
      }
      if (kind === 'speech' && multi) {
        if (dialogue.sourceError || voiceError) throw Error(dialogue.sourceError || voiceError)
        let script = dialogue.source
        let lines = dialogue.voiced
        if (dialogue.unlabelled) {
          showProgress('导演正在识别台词归属…')
          lines = dialogue.labelTurns(await attributeLines(project, shot, lines, c.signal))
          script = lines
            .map((l) => (l.name || '旁白') + (l.offscreen ? '（画外音）' : '') + '：' + l.text)
            .join('\n')
        }
        showProgress('逐句配音 · 1 / ' + lines.length)
        const { audio, turns } = await dubTurns(project, lines, clipSeconds, c.signal, (done, total) =>
          showProgress('逐句配音 · ' + Math.min(done + 1, total) + ' / ' + total),
        )
        c.signal.throwIfAborted()
        dialogue.setSource(script)
        await voiceTake({
          audio,
          text: turns.map((l) => l.text).join('\n'),
          voice: 'dialogue',
          instructed: turns.some((t) => t.instructed),
          narration: turns.every((l) => l.offscreen),
          dialogue: { source: script, turns },
        })
      } else if (kind === 'postprocess') {
        const input = postInput(shot)
        if (!input || !canProcess) throw Error('请确认本镜头的视频和所需组件。')
        const post = await processVideo(input, effects)
        const skipped = skippedFaceRepair(post.faceReport)
        if (post.faceReport && skipped && selected.length === 1) {
          note(faceSummary(post.faceReport) + ' 未替换当前视频。')
          return
        }
        const updated = { ...shot, ...changePost(shot, post) }
        save(updated)
        if (autoTiming && shot.dubbing && status?.timing && !oldRecording && !changedTone)
          await check(updated)
        compare(false)
        if (skipped) {
          note('仅应用了其他画面增强。' + (shot.lipSync?.afterPost ? '请重新同步口型。' : ''))
          return
        }
      } else {
        let data: Record<string, unknown>
        let base = enhanced
        let match: ReturnType<typeof resolveSpeakers> | undefined
        if (kind === 'speech') data = await speechRequest(voice, profile, spokenText(text).text, readDataURL)
        else if (kind === 'music') data = { kind, prompt, seconds }
        else {
          if (timing.error) throw Error(timing.error)
          if (!shot.dubbing || !shot.video || stale || (!multi && (narration || (manual && !mouth))))
            throw Error('请确认本镜头的视频和对白配音。')
          if (multi && (dialogue.syncError || !dialogue.turns.length || oldTools))
            throw Error(dialogue.syncError || '请确认分段配音和组件版本。')
          if (multi) {
            showProgress('导演正在确认说话人…')
            const selection = await identifySpeakers(project, shot, dialogue.onscreen, c.signal)
            const measured = dialogue.turns.map((turn, i) => {
              const cue = shot.dubbing?.timeline?.[i]
              return cue && cue.end - cue.start >= 0.12 ? { ...turn, start: cue.start, end: cue.end } : turn
            })
            match = resolveSpeakers(selection, measured)
            if (!match.segments.length) {
              note('导演未找到能可靠匹配的说话人，已跳过口型并保留现有视频和配音。')
              return
            }
          }
          if (needsPost) {
            showProgress('第 1 步 · ' + (effects.restoreFaces ? 'KEEP 人脸修复、' : '') + '2× 补帧与超分')
            base = await processVideo(shot.video, {
              ...effects,
              upscale: true,
              interpolate: true,
            })
          }
          c.signal.throwIfAborted()
          showProgress(
            (needsPost ? '第 2 步 · ' : '') +
              (match ? '同步 ' + match.segments.length + ' 段对白' : '同步口型'),
          )
          data = {
            kind,
            ...timing.value,
            model: latent ? timing.value.model : undefined,
            video: await asVideoData(base?.video ?? shot.video),
            audio: await readDataURL(shot.dubbing.audio),
            mouth: !multi && manual ? mouth : undefined,
            segments: match?.segments.map(({ start, end, mouth }) => ({ start, end, mouth })),
          }
        }
        const blob = await decode(await api<string>('sound', data, c.signal))
        if (kind === 'speech')
          await voiceTake(
            {
              text: spokenText(text).text,
              voice,
              manualVoice: !profile,
              instructed: false,
              voiceVersion: version,
              narration,
              audio: blob,
            },
            spokenText(text).note,
          )
        else if (kind === 'music') commit({ music: { audio: blob, volume, prompt } })
        else {
          if (base) choose(postSettings(base))
          const completed: Shot = {
            ...shot,
            timing: undefined,
            synced: blob,
            lipSync: {
              ...timing.value,
              afterPost: base ? true : undefined,
              segments: match?.segments,
              casting: match && {
                provider: project.agents.director,
                skipped: match.skipped,
                decisions: match.decisions,
              },
            },
            mouth: !multi && manual ? mouth : undefined,
            processed: base,
          }
          save(completed)
          if (autoTiming && status?.timing) {
            await check(completed)
            note(service('sync') + ' 已完成，复核结果见对白口型。')
            return
          }
          showProgress('导演复核口型与音轨…')
          try {
            const sheet = canReview(project)
              ? (await inspectVideo(blob, completed, c.signal)).sheet
              : undefined
            const updated = { ...episode, shots: episode.shots.map((s, i) => (i === index ? completed : s)) }
            const audit = await auditSync(project, updated, index, sheet, c.signal)
            c.signal.throwIfAborted()
            save({ ...completed, lipSync: { ...completed.lipSync!, audit } })
          } catch (e) {
            note(c.signal.aborted ? '同步已保存，已停止导演复核。' : '同步已保存，复核未完成。' + message(e))
            return
          }
        }
      }
      note(
        kind === 'postprocess' && shot.lipSync?.afterPost
          ? '画面增强已更新，请重新同步口型。'
          : service(kind) + ' 已完成，将用于连播和导出。',
      )
    } catch (e) {
      fail(c.signal.aborted ? '已取消本机任务。' : message(e))
    } finally {
      abort.current = null
      showProgress('')
      setJob(undefined)
    }
  }
  function effectOption([key, label, detail]: (typeof options)[number]) {
    return (
      <label key={key}>
        <input
          type="checkbox"
          aria-label={label}
          checked={!!effects[key]}
          disabled={!effects[key] && !status?.postprocess?.[key]}
          onChange={(e) => choose({ ...effects, [key]: e.target.checked })}
        />
        {label}
        <small>
          {detail}
          {status && !status.postprocess?.[key] && ' · 不可用'}
        </small>
      </label>
    )
  }
  const keepOptions = (
    <>
      <small>KEEP 仅限非商业用途（S-Lab License 1.0），商用请另获授权。</small>
      {effects.restoreFaces && (
        <div className="snd-row snd-keep">
          <label>
            修复强度
            <input
              aria-label="人脸修复强度"
              type="range"
              min="0.1"
              max="1"
              step="0.01"
              value={faceStrength(effects)}
              disabled={!status?.postprocess?.restoreFaces}
              onChange={(e) => choose({ ...effects, faceStrength: +e.target.value })}
            />
            {Math.round(faceStrength(effects) * 100)}%
          </label>
          <small>
            在补帧和超分前只修复可稳定跟踪的脸。过小、遮挡或侧转的脸可能跳过。强度过高可能改变五官。
          </small>
        </div>
      )}
      {status &&
        !status.postprocess?.restoreFaces &&
        (panel === 'sound' || !status.postprocess?.detail?.includes('npm run local:keep')) && (
          <small className={effects.restoreFaces ? 'warn' : ''}>
            KEEP 未就绪。运行 <code>npm run local:keep</code> 后刷新组件，或不勾选人脸修复。
          </small>
        )}
    </>
  )
  const report = shot.processed?.faceReport
  const faceResult = report && (
    <small className={skippedFaceRepair(report) ? 'warn' : ''}>{faceSummary(report)}</small>
  )
  function action(kind: SoundTool, disabled: boolean) {
    const Icon = controls[kind]
    let component = status?.[kind]
    if (kind === 'speech' && directSingle) component = designs ? status?.design : status?.instructed
    if (kind === 'speech' && reference) component = status?.clone
    if (kind === 'speech' && selectedPreset?.source === 'Kokoro') component = status?.kokoro
    if (kind === 'speech' && multi)
      component = { ready: !voiceError, detail: voiceError || '按实际录音时长排入本镜，超长时保留原配音。' }
    if (kind === 'sync' && latent) component = status?.latentsync
    return (
      <div className="snd-action">
        <button
          type="button"
          className="pr-btn"
          disabled={!!busy || !component?.ready || disabled}
          onClick={() => void make(kind)}
        >
          {kind === busy ? <LoaderCircle className="spin" /> : <Icon />}
          {busy === kind
            ? progress || '本机处理中…'
            : kind === 'speech' && multi
              ? '生成分段配音'
              : tasks[kind]}
        </button>
        {job?.kind === kind ? (
          <RenderTime since={job.since} service={service(kind)} minutes={limits[kind]} queued />
        ) : (
          <small>
            {status ? component?.detail || '未找到本地组件，请更新本地工具包。' : '正在检查本地组件…'}
            {kind === 'sync' &&
              latent &&
              status &&
              !component?.ready &&
              !component?.detail?.includes('npm run local:latentsync') && (
                <>
                  {' '}
                  安装后刷新组件。<code>npm run local:latentsync</code>
                </>
              )}
          </small>
        )}
      </div>
    )
  }
  return (
    <Modal
      title="后期处理"
      wide
      close={() => {
        abort.current?.abort()
        close()
      }}
    >
      <div className="snd">
        <div className="snd-info">
          <span>
            本机渲染 · 镜头 {index + 1} · {+clipSeconds.toFixed(2)} 秒
          </span>
          <button className="pr-btn" disabled={!!busy} onClick={() => scan((x) => x + 1)}>
            刷新组件
          </button>
        </div>
        <div className="snd-tabs">
          <button disabled={!!busy} aria-pressed={panel === 'sound'} onClick={() => open('sound')}>
            配音与配乐
          </button>
          <button disabled={!!busy} aria-pressed={panel === 'post'} onClick={() => open('post')}>
            画面增强
          </button>
        </div>
        {panel === 'post' ? (
          <fieldset disabled={!!busy}>
            <legend>镜头后期</legend>
            <small>
              {shot.video
                ? `每次从${shot.synced && !shot.lipSync?.afterPost ? '口型同步视频' : '原片'}处理，保留原片和独立音轨。MuseTalk 请先同步口型。LatentSync 可先增强画面再同步口型。`
                : '请先生成本镜视频。'}
            </small>
            {shot.lipSync?.afterPost && (
              <small className="warn">重新处理或撤销增强会清除基于当前增强画面的口型。</small>
            )}
            <div className="snd-effects">{options.map(effectOption)}</div>
            {keepOptions}
            {action('postprocess', !canProcess)}
            {shot.processed && result && (
              <>
                <div className="snd-row">
                  <strong>已应用</strong>
                  <small>{postSummary(shot.processed)}</small>
                </div>
                {faceResult}
                <video
                  key={String(before)}
                  className="snd-preview"
                  muted
                  controls
                  playsInline
                  src={before ? postBefore : result}
                />
                <div className="snd-row">
                  <button className="pr-btn" aria-pressed={before} onClick={() => compare(!before)}>
                    {before ? '看处理结果' : '看处理前'}
                  </button>
                  <a className="pr-btn" href={result} download="后期视频.mp4">
                    {shot.lipSync?.afterPost ? '下载增强底片' : '下载后期视频'}
                  </a>
                  <button
                    className="pr-btn"
                    onClick={() => {
                      save(changePost(shot))
                      fail('')
                      note(
                        shot.lipSync?.afterPost
                          ? '已撤销增强和口型，保留原片与配音。'
                          : '已恢复处理前的视频。',
                      )
                    }}
                  >
                    撤销画面增强
                  </button>
                </div>
                <small>
                  正在预览{before ? '处理前' : '处理后'}
                  的画面。配音、环境音和配乐在镜头播放器及导出本集时混入。
                </small>
              </>
            )}
          </fieldset>
        ) : (
          <>
            <div className="snd-tabs" aria-label="配音方式">
              <button disabled={!!busy} aria-pressed={!multi} onClick={() => setMulti(false)}>
                单人配音
              </button>
              <button disabled={!!busy} aria-pressed={multi} onClick={() => setMulti(true)}>
                多人分段
              </button>
            </div>
            <fieldset disabled={!!busy}>
              <legend>{multi ? '分段配音' : '镜头配音'}</legend>
              {(shot.voiceDirection || shot.intonation) && (
                <small>
                  分镜表演 · {[shot.voiceDirection, shot.intonation].filter(Boolean).join(' · ')}
                  {delivery !== 'auto' && '（使用手选语气）'}
                </small>
              )}
              <div className="snd-row">
                <label>配音语气</label>
                <select
                  aria-label="配音语气"
                  value={delivery}
                  onChange={(e) => selectDelivery(e.target.value as DeliveryChoice)}
                >
                  <option value="auto">
                    跟随导演与剧情
                    {!multi &&
                      ' · ' +
                        deliveries[
                          deliveryFor(
                            shot,
                            text,
                            narration,
                            'auto',
                            spokenText(text).note ||
                              shot.dubbing?.deliveryNote ||
                              spokenText(shot.dialogue).note,
                          )
                        ]}
                  </option>
                  {Object.entries(deliveries).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
                {shot.dubbing && !imported && (
                  <button className="pr-btn" disabled={stale} onClick={() => void make('acting')}>
                    应用到现有配音
                  </button>
                )}
              </div>
              <small>
                可在台词前写（惊慌）或（低声）。提示不朗读。按原声调整音高、轻重与收尾，时长不变，选择原声可恢复。
              </small>
              <div className="snd-row">
                <label>
                  <input
                    type="checkbox"
                    checked={instructed}
                    disabled={designs || !status?.instructed?.ready}
                    onChange={(e) => setDirection(e.target.checked)}
                  />
                  千问 1.7B 语气指令
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={wantAlignment && !!status?.align?.ready}
                    disabled={!status?.align?.ready}
                    onChange={(e) => setAlignment(e.target.checked)}
                  />
                  逐词对齐
                </label>
              </div>
              <small>
                {instructed
                  ? project.agents.director === 'demo'
                    ? '离线演示使用分镜语气。'
                    : '自动语气会将台词和场景文字交给导演逐句指导，千问在本机合成。'
                  : '未启用 1.7B，使用原配音流程。'}
                {status?.align?.ready
                  ? '对齐失败时使用实测发声区间。'
                  : '本机未启用对齐模型，按实际发声区间计时。'}
              </small>
              {(multi ? instructed : directSingle) && (
                <div className="snd-row">
                  <label>
                    <input
                      type="checkbox"
                      disabled={!!lock}
                      checked={!lock && followVoice}
                      onChange={(e) => setFollowVoice(e.target.checked)}
                    />
                    先配音，再按自然语速调整镜头时长
                  </label>
                  {lock && <small>{lock}，锁定时长。超长不会截断。</small>}
                </div>
              )}
              {instructed && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={continuous}
                      onChange={(e) => setContinuous(e.target.checked)}
                    />
                    同角色连续录制，按分镜拆分
                  </label>
                  {continuous && (
                    <small>
                      本集配音可跨镜合录，每组最多 8
                      句。单镜仅合录本镜自动语气的千问台词。停顿不清时缩小分组重录。
                    </small>
                  )}
                </>
              )}
              {shot.dubbing?.performance && (
                <details>
                  <summary>
                    逐句表演与节奏 · 录音 {shot.dubbing.performance.recorded.toFixed(2)} 秒 · 镜头{' '}
                    {shot.seconds} 秒
                  </summary>
                  {shot.dubbing.performance.lines.map((l, i, lines) => (
                    <p key={i}>
                      {l.recording?.instruct &&
                        !lines.slice(0, i).some((other) => other.recording?.id === l.recording?.id) && (
                          <small>整段表演 · {l.recording.instruct}</small>
                        )}
                      {l.name} {l.start.toFixed(2)}–{l.end.toFixed(2)} 秒　{l.text}
                      <br />
                      <small>{l.instruct || '沿用绑定音色'}</small>
                      {l.recording && (
                        <small>
                          {l.recording.retry ? '分组重录' : '连续录制'} · {l.recording.index}/
                          {l.recording.count} · 原录音 {l.recording.start.toFixed(2)}–
                          {l.recording.end.toFixed(2)} 秒
                          {l.recording.method === 'words'
                            ? ' · 逐词对齐'
                            : l.recording.method === 'pause'
                              ? ' · 停顿切分'
                              : ' · 单句'}
                        </small>
                      )}
                    </p>
                  ))}
                </details>
              )}
              {oldRecording ? (
                <small className="warn">{oldRecording}</small>
              ) : (
                changedTone && <small>表演要求已变化，下次使用配音时会从原声重新处理。</small>
              )}
              {shot.dubbing?.timeline?.map((line, i) => (
                <small key={i}>
                  {line.name || (line.offscreen ? '旁白' : '对白')} · {line.start.toFixed(2)}–
                  {line.end.toFixed(2)} 秒 ·{' '}
                  {line.words?.length ? '逐词对齐' : line.phrases?.length ? '实测发声' : '原始时码'}
                  {line.offscreen && ' · 画外音'}
                </small>
              ))}
              {multi ? (
                <DialogueEditor dialogue={dialogue} cast={cast} />
              ) : (
                <>
                  <div className="snd-row">
                    <select
                      aria-label="配音类型"
                      value={narration ? 'narration' : 'dialogue'}
                      onChange={(e) => narrate(e.target.value === 'narration')}
                    >
                      <option value="dialogue">角色对白</option>
                      <option value="narration">旁白 / 画外音</option>
                    </select>
                    <select
                      aria-label="配音音色"
                      value={voice}
                      onChange={(e) => {
                        setVoice(e.target.value)
                        preview(false)
                      }}
                    >
                      {cast.size > 0 && (
                        <optgroup label="跟随角色">
                          {[...cast.values()].map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {['千问', 'Kokoro'].map((group) => (
                        <optgroup key={group} label={group + ' · 仅本镜使用'}>
                          {voiceCatalog
                            .filter((item) => item.source === group)
                            .map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.label}
                              </option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="pr-btn"
                      disabled={designs}
                      aria-pressed={previewing}
                      onClick={() => preview(!previewing)}
                    >
                      {previewing ? '关闭试听' : '试听音色'}
                    </button>
                  </div>
                  {previewing && !designs && (
                    <audio
                      aria-label="本镜音色试听"
                      controls
                      autoPlay
                      src={reference ? previewUrl : selectedPreset?.preview}
                    />
                  )}
                  <small>
                    {designs
                      ? '本镜使用千问 VoiceDesign，生成后可试听实际声线。'
                      : profile
                        ? '跟随「' + cast.get(voice)?.name + '」的资产音色。更换绑定后需要重新生成配音。'
                        : '当前选择仅用于本镜。可在「资产 → 角色音色」绑定预设或导入自己的录音。'}
                  </small>
                  <textarea
                    aria-label="配音文本"
                    rows={2}
                    maxLength={600}
                    value={text}
                    placeholder="输入需要朗读的台词或旁白"
                    onChange={(e) => setText(e.target.value)}
                  />
                </>
              )}
              {action('speech', multi ? !!dialogue.sourceError : !text.trim())}
              {status?.instructed?.ready && wantDirection && batchCount > 0 && (
                <>
                  <button className="pr-btn" onClick={() => void make('speech', true)}>
                    本集先配音并调整时长 · {batchCount} 镜
                  </button>
                  <small>
                    按分镜原文与角色绑定音色逐镜保存。跳过已有视频、配音、手动字幕和无对白镜头。请先为说话角色绑定音色。
                  </small>
                </>
              )}
              {speech && (
                <>
                  <div className="snd-row">
                    <audio
                      key={speech}
                      controls
                      src={speech}
                      onLoadedMetadata={(e) => measure(e.currentTarget.duration)}
                    />
                    <a className="pr-btn" href={speech} download="镜头配音.wav">
                      下载配音
                    </a>
                    <button
                      className="pr-btn"
                      onClick={() => {
                        changeVoice()
                        measure(0)
                      }}
                    >
                      移除配音
                    </button>
                  </div>
                  {length > clipSeconds + 0.05 && (
                    <small className="warn">
                      录音长于镜头，预览和导出将在镜头结束时截断。请精简配音文本后重新生成。
                    </small>
                  )}
                  {stale && !oldRecording && !imported && (
                    <small>文字或音色已修改，请重新生成配音以应用变化。</small>
                  )}
                  <small>
                    有配音的镜头会静音原声。重新生成或移除配音会清除旧口型及基于该口型的画面增强。
                  </small>
                </>
              )}
            </fieldset>
            <fieldset disabled={!!busy}>
              <legend>对白口型</legend>
              <label>
                <input
                  type="checkbox"
                  checked={autoTiming}
                  onChange={(e) => {
                    setAutoTiming(e.target.checked)
                    save({ autoTiming: e.target.checked })
                  }}
                />{' '}
                导演自动检查并校准口型
              </label>
              <small>
                画面和角色配音齐全后逐帧对照开合节奏。人声仅在本机分析。
                {project.agents.director !== 'demo' &&
                  '导演会收到对白、时码' +
                    (canReview(project) && shot.timingVision !== false ? '和抽帧' : '') +
                    '，可能消耗额度。'}{' '}
                复测无改善则保留原片。
              </small>
              {status?.timing?.ready === false && <small className="warn">{status.timing.detail}</small>}
              <div className="snd-row">
                <button
                  className="pr-btn"
                  disabled={
                    !shot.video || !shot.dubbing || shot.dubbing.narration || shot.videoSource === 'demo'
                  }
                  onClick={() => void make('timing')}
                >
                  检查并校准本镜
                </button>
                {calibrated && (
                  <button className="pr-btn" onClick={() => save({ timing: undefined })}>
                    撤销自动校准
                  </button>
                )}
              </div>
              {shot.timing && <TimingLines report={shot.timing} />}
              {calibrated && uncalibrated && speech && (
                <LipPreview
                  source={uncalibrated}
                  result={calibrated}
                  calibrated
                  speech={shot.timing?.embeddedSpeech ? undefined : speech}
                  enhanced={false}
                />
              )}
              {busy && progress && <small role="status">{progress}</small>}
              {multi ? (
                <>
                  <strong>LatentSync 1.6 · 导演自动分段</strong>
                  <small>
                    导演 · {labels[project.agents.director]}　
                    {project.agents.director === 'demo'
                      ? '在本机结合站位和造型匹配人脸。'
                      : canReview(project)
                        ? '同步时将本镜首帧、角色造型图和分镜对白交给导演判断，可能消耗额度。'
                        : '同步时导演依据本镜对白、站位与本机检测结果判断，可能消耗额度。'}
                    无把握的角色保留声音和原画。
                  </small>
                  {dialogue.syncError && <small>{dialogue.syncError}</small>}
                  {shot.lipSync?.casting?.decisions.map((m) => (
                    <small key={m.name}>
                      {m.name} · 人脸 {m.face + 1}　{m.reason}
                    </small>
                  ))}
                  {!!shot.lipSync?.casting?.skipped.length && (
                    <small className="warn">已跳过口型 · {shot.lipSync.casting.skipped.join('、')}</small>
                  )}
                </>
              ) : narration ? (
                <small>旁白和画外音只混入声音，不同步口型。</small>
              ) : (
                <>
                  <div className="snd-row">
                    <select
                      aria-label="口型模型"
                      value={lip.model}
                      onChange={(e) =>
                        setLip({ ...lip, model: e.target.value === 'latentsync' ? 'latentsync' : 'musetalk' })
                      }
                    >
                      <option value="musetalk">MuseTalk 1.5</option>
                      <option value="latentsync">LatentSync 1.6</option>
                    </select>
                    <select
                      aria-label="口型定位"
                      value={manual ? 'manual' : 'auto'}
                      onChange={(e) => setManual(e.target.value === 'manual')}
                      disabled={!source}
                    >
                      <option value="auto">自动定位</option>
                      <option value="manual">手动点选说话人</option>
                    </select>
                    <small>单人正脸建议自动定位。多人、动漫或侧脸可手动点选。</small>
                  </div>
                  {manual && lipSource && (
                    <MouthPicker key={lipSource} source={lipSource} mouth={mouth} setMouth={setMouth} />
                  )}
                  <LipCalibration draft={lip} setDraft={setLip} seconds={clipSeconds} timing={timing} />
                </>
              )}
              {multi && (
                <div className="snd-row">
                  <label>
                    偏移（毫秒）
                    <input
                      aria-label="口型偏移"
                      type="number"
                      min="-300"
                      max="300"
                      step="1"
                      value={lip.offsetMs}
                      onChange={(e) => setLip({ ...lip, offsetMs: e.target.value })}
                    />
                  </label>
                  <small className={timing.error ? 'warn' : ''}>
                    {timing.error || '正值让所有口型延后，负值提前，配音时间不变。'}
                  </small>
                </div>
              )}
              {latent && source && (multi || !narration) && (
                <>
                  <div className="snd-row">
                    <label>
                      <input
                        type="checkbox"
                        checked={useEnhanced}
                        onChange={(e) => setUseEnhanced(e.target.checked)}
                      />
                      {reusable ? '在增强片上同步' : '先超分、补帧，再同步口型'}
                    </label>
                    <small>
                      {enhanced
                        ? postSummary(enhanced) + ' · 复用干净底片'
                        : needsPost
                          ? '从原片自动完成' +
                            (effects.restoreFaces ? ' KEEP 人脸修复、' : '') +
                            ' 2× 补帧、2× 超分，再同步。'
                          : '本次直接使用原片。'}
                    </small>
                  </div>
                  {autoEnhance && (
                    <>
                      <div className="snd-effects">{effectOption(keepOption)}</div>
                      {keepOptions}
                      {enhanced && faceResult}
                    </>
                  )}
                  {needsPost &&
                    status &&
                    !postReady &&
                    !(effects.restoreFaces && !status.postprocess?.restoreFaces) && (
                      <small className="warn">
                        请运行 npm run local:postprocess 安装增强组件并刷新，或取消勾选使用原片。
                      </small>
                    )}
                </>
              )}
              {oldTools && (
                <small className="warn">本地工具尚不支持分段口型。请更新组件目录中的脚本并刷新。</small>
              )}
              {shot.processed && !autoEnhance && (
                <small className="warn">将使用原片，同步成功后清除旧画面增强。</small>
              )}
              {project.agents.director !== 'demo' && (multi || !narration) && (
                <small>
                  同步后自动交给{labels[project.agents.director]}导演复核{canReview(project) ? '抽帧、' : ''}
                  台词、时间和音轨电平，可能消耗额度。不会上传音频。
                </small>
              )}
              {action(
                'sync',
                !lipSource ||
                  !speech ||
                  (multi ? !!dialogue.syncError || !dialogue.turns.length || !!oldTools : narration) ||
                  (needsPost && !postReady) ||
                  stale ||
                  !!timing.error ||
                  length > clipSeconds + 0.05 ||
                  (!multi && manual && !mouth),
              )}
              {sync && (
                <small>
                  当前结果 · {lipModels[shot.lipSync?.model ?? 'musetalk']} · {lipSummary(shot.lipSync ?? {})}
                  {shot.lipSync?.afterPost && ' · 已在增强片上同步'}
                </small>
              )}
              {sync && shot.lipSync?.audit && (
                <details className="shot-audit">
                  <summary>导演审查 · 口型与声音</summary>
                  <div>
                    <AuditLines title="同步后复核" audit={shot.lipSync.audit} />
                  </div>
                </details>
              )}
              {sync && syncBefore && (
                <LipPreview
                  key={sync}
                  source={syncBefore}
                  result={sync}
                  enhanced={!!shot.lipSync?.afterPost}
                />
              )}
              {sync && (
                <div className="snd-row">
                  <a className="pr-btn" href={sync} download="同步口型.mp4">
                    下载口型视频
                  </a>
                  <button
                    className="pr-btn"
                    onClick={() => {
                      save({ ...removeLipSync(shot), mouth: undefined })
                      fail('')
                      note(shot.lipSync?.afterPost ? '已移除口型，保留增强画面。' : '已恢复原镜头。')
                    }}
                  >
                    {shot.lipSync?.afterPost ? '恢复增强底片' : '恢复原镜头'}
                  </button>
                </div>
              )}
            </fieldset>
            <AmbiencePanel
              episode={episode}
              index={index}
              disabled={!!busy}
              progress={progress}
              make={(batch) => void make('ambience', batch)}
              save={(ambience) => save({ ambience })}
            />
            <SubtitlesPanel
              episode={episode}
              shot={shot}
              disabled={!!busy}
              save={(subtitles) => commit({ subtitles })}
            />
            <fieldset disabled={!!busy}>
              <legend>本集背景音乐</legend>
              <textarea
                aria-label="配乐描述"
                maxLength={500}
                rows={2}
                value={prompt}
                onChange={(e) => describe(e.target.value)}
              />
              <div className="snd-row">
                <label>
                  秒数{' '}
                  <input
                    aria-label="配乐秒数"
                    type="number"
                    min="10"
                    max="120"
                    value={seconds}
                    onChange={(e) => durationChange(+e.target.value)}
                  />
                </label>
                <label>
                  混音音量 {Math.round(volume * 100)}%{' '}
                  <input
                    aria-label="背景音乐音量"
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={volume}
                    onChange={(e) => {
                      const v = +e.target.value
                      changeVolume(v)
                      if (episode.music) commit({ music: { ...episode.music, volume: v } })
                    }}
                  />
                </label>
              </div>
              <small>本集约 {duration} 秒。音乐不足时循环播放，超出时随画面结束。</small>
              {action('music', !prompt.trim() || !Number.isInteger(seconds) || seconds < 10 || seconds > 120)}
              {bgm && (
                <div className="snd-row">
                  <audio
                    controls
                    src={bgm}
                    ref={(node) => {
                      if (node) node.volume = volume
                    }}
                  />
                  <a className="pr-btn" href={bgm} download="本集配乐.wav">
                    下载音乐
                  </a>
                  <button className="pr-btn" onClick={() => commit({ music: undefined })}>
                    移除音乐
                  </button>
                </div>
              )}
            </fieldset>
          </>
        )}
        {busy && (
          <button className="pr-btn" onClick={() => abort.current?.abort()}>
            停止生成
          </button>
        )}
        <div role="status" className={error ? 'warn' : ''}>
          {error || notice || '生成结果自动保存在项目中。处理时关闭窗口将取消本次任务。'}
        </div>
      </div>
    </Modal>
  )
}
