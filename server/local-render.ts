import childProcess from 'node:child_process'
import fs, { realpathSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { componentRoot as root } from './component-root.ts'
import { releaseManagedH3 } from './h3-service.ts'
import { releaseManagedModels } from './comfy-service.ts'
import { withDeadline } from './deadline.ts'
import type { FaceReport, SoundTool } from '../src/sound.ts'
import { musicTimeout, postprocessTimeout, speechTimeout, syncTimeout } from '../src/timeouts.ts'

// Share one GPU queue across all open projects. Queued jobs never start after a cancellation.
let tail = Promise.resolve()
export function renderLocal<T>(signal: AbortSignal, generate: () => Promise<T>): Promise<T> {
  const work = tail.then(() => {
    signal.throwIfAborted()
    return generate()
  })
  tail = work.then(
    () => {},
    () => {},
  )
  return work
}

const local = join(root, '.local')
type Worker = SoundTool | 'kokoro' | 'timing'
// Pin each backend's own speaker IDs. Changing a UI label must not change the executable.
const qwenVoices = new Set([
  'Vivian',
  'Serena',
  'Uncle_Fu',
  'Dylan',
  'Eric',
  'Ryan',
  'Aiden',
  'Ono_Anna',
  'Sohee',
])
const kokoroVoices = new Set([
  ...Array.from({ length: 28 }, (_, i) => 'kokoro:' + i),
  ...Array.from({ length: 8 }, (_, i) => 'kokoro:' + (45 + i)),
])
const python = (kind: Worker) =>
  kind === 'timing'
    ? join(local, 'musetalk', 'venv', 'Scripts', 'python.exe')
    : kind === 'postprocess'
      ? join(local, 'ComfyUI_windows_portable', 'python_embeded', 'python.exe')
      : join(local, 'python311', 'Scripts', 'python.exe')
const scripts = {
  timing: 'lip_timing',
  speech: 'qwen-tts',
  kokoro: 'kokoro',
  sync: 'musetalk',
  music: 'ace-music',
  postprocess: 'postprocess',
}
const labels = {
  timing: '自动口型校准',
  speech: 'Qwen3-TTS',
  kokoro: 'Kokoro CPU',
  sync: 'MuseTalk',
  music: 'ACE-Step',
  postprocess: '本机视频后期',
}
const tasks = {
  align: '本机逐词对齐',
  timing: '本机逐帧校准',
  speech: '本机配音',
  sync: '本机口型同步',
  music: '本机背景音乐生成',
  postprocess: '本机视频后期',
}
const limits = {
  align: speechTimeout,
  timing: syncTimeout,
  speech: speechTimeout,
  sync: syncTimeout,
  music: musicTimeout,
  postprocess: postprocessTimeout,
}
const effects = ['restoreFaces', 'deflicker', 'upscale', 'interpolate'] as const
const effectNames = { restoreFaces: 'KEEP 修脸', deflicker: '减闪', upscale: '超分辨率', interpolate: '补帧' }
const missingKeep = 'KEEP 修脸未就绪，请在组件目录运行 npm run local:keep，或取消勾选。'
type WorkerResult = Partial<Record<(typeof effects)[number], boolean>> & {
  faceReport?: FaceReport
  timing?: import('../src/sound.ts').TimingReport
  ready?: boolean
  clone?: { ready?: boolean }
  instructed?: { ready?: boolean }
  design?: { ready?: boolean }
  align?: { ready?: boolean }
  words?: { text: string; start: number; end: number }[]
  latentsync?: { ready?: boolean; detail?: string }
  segmented?: boolean
  ok?: boolean
  detail?: string
  seconds?: number
  width?: number
  height?: number
  fps?: number
}
const missingClone =
  '本机缺少 Qwen3-TTS 0.6B Base。请在组件目录运行 npm run local:speech -- setup --part clone，桌面版首次安装后运行 npm run local:link 并重启。'
const missingInstructed =
  '表演指令需要 Qwen3-TTS 1.7B CustomVoice，请运行 npm run local:speech -- setup --part instructed。'
const missingDesign =
  '声线设计需要 Qwen3-TTS 1.7B VoiceDesign，请运行 npm run local:speech -- setup --part design。'
const missingAlign =
  '逐词对齐需要 Qwen3-ForcedAligner 0.6B，请运行 npm run local:speech -- setup --part align。'
const speechComponents = {
  align: missingAlign,
  design: missingDesign,
  instructed: missingInstructed,
  clone: missingClone,
}
const command = (kind: Worker) => join(root, 'scripts', scripts[kind] + '.py')
const installed = (kind: Worker) => root && fs.existsSync(python(kind)) && fs.existsSync(command(kind))
const missing = (kind: Worker) => ({
  ready: false,
  detail:
    '在组件目录运行 npm run local:' +
    (kind === 'timing' ? 'sync' : kind) +
    ' 安装 ' +
    labels[kind] +
    '。桌面版首次安装后运行 npm run local:link 并重启。',
})

function invoke(kind: Worker, mode: 'status' | 'run' | 'align', data: object, signal: AbortSignal) {
  return new Promise<WorkerResult>((resolve, reject) => {
    signal.throwIfAborted()
    const env: NodeJS.ProcessEnv = {
      PYTHONUTF8: '1',
      PYTHONNOUSERSITE: '1',
      HF_HUB_OFFLINE: '1',
      TRANSFORMERS_OFFLINE: '1',
      HF_HUB_DISABLE_TELEMETRY: '1',
      PYTHONIOENCODING: 'utf-8',
      DO_NOT_TRACK: '1',
    }
    for (const k of [
      'SystemRoot',
      'windir',
      'USERPROFILE',
      'LOCALAPPDATA',
      'APPDATA',
      'ProgramData',
      'ProgramFiles',
      'PATH',
      'TEMP',
      'TMP',
      'ComSpec',
      'SystemDrive',
      'NUMBER_OF_PROCESSORS',
      'PATHEXT',
      'CUDA_PATH',
      'PROCESSOR_ARCHITECTURE',
    ])
      if (process.env[k]) env[k] = process.env[k]
    const child = childProcess.spawn(python(kind), ['-s', '-B', command(kind), mode], {
      cwd: root,
      windowsHide: true,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let out = ''
    const stop = () => {
      // Terminate only the process tree we created, including the isolated venv worker.
      if (!child.pid || child.exitCode !== null) return
      if (process.platform === 'win32') {
        const killer = childProcess.spawn(
          join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore' },
        )
        killer.once('error', () => child.kill())
      } else child.kill()
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (s: string) => {
      out = (out + s).slice(mode === 'align' ? -512_000 : -32768)
    })
    child.once('error', () => reject(Error('无法启动本地组件，请检查安装。')))
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) return reject(signal.reason)
      let result
      try {
        result = JSON.parse(out.trim().split(/\r?\n/).at(-1) || '')
      } catch {}
      if (mode === 'status' && typeof result?.ready === 'boolean') return resolve(result)
      if (code === 0 && result?.ok === true) return resolve(result)
      const msg = typeof result?.detail === 'string' ? result.detail : ''
      if (mode === 'align') return reject(Error(msg || '本机逐词对齐失败，请检查对齐组件。'))
      if (kind === 'timing') return reject(Error(msg || '自动口型校准失败，请检查本机口型组件。'))
      if (kind === 'postprocess')
        return reject(Error(msg || '视频后期处理失败，请检查组件、显存和输入视频。'))
      if (kind === 'sync' && 'model' in data && data.model === 'latentsync')
        return reject(Error('LatentSync 1.6 处理失败。' + (msg || '请检查本地组件、说话人位置和显存。')))
      const hint = /out of memory|显存|内存/i.test(msg)
        ? '显存或内存不足，请释放资源后重试。'
        : /人脸|face/i.test(msg)
          ? '没有检测到清晰的人脸，请使用单人正面镜头。'
          : /时长|duration/i.test(msg)
            ? '音频与镜头时长不匹配，请调整台词或镜头长度。'
            : '请检查本地组件和输入素材。'
      reject(Error(labels[kind] + ' 处理失败。' + hint))
    })
    child.stdin.end(JSON.stringify(data))
  })
}

export async function soundStatus() {
  let latentsync = {
    ready: false,
    segmented: false,
    detail: '未安装口型模型，请运行 npm run local:latentsync。',
  }
  // Probe optional speech models independently, including older component bundles.
  let clone = { ready: false, detail: missingClone }
  let instructed = { ready: false, detail: missingInstructed }
  let design = { ready: false, detail: missingDesign }
  let align = { ready: false, detail: missingAlign }
  const tools = Object.fromEntries(
    await Promise.all(
      (Object.keys(scripts) as Worker[]).map(async (kind) => {
        const result = installed(kind)
          ? await invoke(kind, 'status', {}, AbortSignal.timeout(20_000)).catch(() => undefined)
          : undefined
        if (kind === 'sync' && result?.latentsync)
          latentsync = {
            ready: result.latentsync.ready === true,
            segmented: result.segmented === true,
            detail: result.latentsync.detail || latentsync.detail,
          }
        if (kind === 'speech' && result?.clone?.ready === true)
          clone = { ready: true, detail: '本机 Qwen3-TTS 0.6B Base 已就绪' }
        if (kind === 'speech' && result?.instructed?.ready === true)
          instructed = { ready: true, detail: '本机 Qwen3-TTS 1.7B CustomVoice 已就绪' }
        if (kind === 'speech' && result?.design?.ready === true)
          design = { ready: true, detail: '本机 Qwen3-TTS 1.7B VoiceDesign 已就绪' }
        if (kind === 'speech' && result?.align?.ready === true)
          align = { ready: true, detail: '本机 Qwen3-ForcedAligner 0.6B 已就绪' }
        if (kind === 'postprocess') {
          const status = result?.ready ? result : undefined
          return [
            kind,
            {
              ready: effects.some((effect) => status?.[effect] === true),
              detail: result?.detail || missing(kind).detail,
              restoreFaces: status?.restoreFaces === true,
              deflicker: status?.deflicker === true,
              upscale: status?.upscale === true,
              interpolate: status?.interpolate === true,
            },
          ]
        }
        return [kind, result?.ready ? { ready: true, detail: labels[kind] + ' 已就绪' } : missing(kind)]
      }),
    ),
  )
  return { ...tools, clone, instructed, design, align, latentsync }
}

function decode(data: unknown, kind: 'audio' | 'video') {
  if (typeof data !== 'string') throw Error('请先生成本镜头的视频和配音。')
  const prefix = kind === 'audio' ? /^data:audio\/(?:wav|x-wav);base64,/ : /^data:video\/(?:webm|mp4);base64,/
  const match = prefix.exec(data)
  if (!match || data.length > 46 * 1024 ** 2) throw Error('素材过大或格式不支持。')
  const bytes = Buffer.from(data.slice(match[0].length), 'base64')
  if (
    kind === 'audio'
      ? bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE'
      : bytes.toString('ascii', 4, 8) !== 'ftyp' && bytes.toString('hex', 0, 4) !== '1a45dfa3'
  )
    throw Error('无效的音频或视频素材。')
  return bytes
}

function referenceWav(data: unknown) {
  const error = '参考音频需为 3 至 20 秒的 24 kHz 单声道 16 位 PCM WAV。'
  const prefix = 'data:audio/wav;base64,'
  if (typeof data !== 'string' || !data.startsWith(prefix) || data.length > 1_400_000) throw Error(error)
  const bytes = Buffer.from(data.slice(prefix.length), 'base64')
  if (
    bytes.length < 44 ||
    bytes.length > 1024 ** 2 ||
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.readUInt32LE(4) + 8 !== bytes.length ||
    bytes.toString('latin1', 8, 12) !== 'WAVE'
  )
    throw Error(error)
  let pcm = false
  // WAV permits extra chunks, for example LIST metadata, before the sample data.
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = bytes.toString('latin1', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const start = offset + 8
    if (start + size > bytes.length) throw Error(error)
    if (id === 'fmt ') {
      if (
        pcm ||
        size < 16 ||
        bytes.readUInt16LE(start) !== 1 ||
        bytes.readUInt16LE(start + 2) !== 1 ||
        bytes.readUInt32LE(start + 4) !== 24000 ||
        bytes.readUInt16LE(start + 12) !== 2 ||
        bytes.readUInt16LE(start + 14) !== 16
      )
        throw Error(error)
      pcm = true
    } else if (id === 'data') {
      if (!pcm || size % 2 || size < 3 * 48000 || size > 20 * 48000) throw Error(error)
      if (!bytes.subarray(start, start + size).some(Boolean))
        throw Error('参考音频是静音，请换一段清晰的人声。')
      return bytes
    }
    offset = start + size + (size % 2)
  }
  throw Error(error)
}

function postprocessedClip(
  video: string,
  { width, height, seconds, fps, faceReport }: WorkerResult,
  keep: boolean,
) {
  if (
    !width ||
    !height ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    Math.min(width, height) < 1 ||
    Math.max(width, height) > 3840 ||
    Math.min(width, height) > 2160 ||
    typeof fps !== 'number' ||
    !(fps > 0 && fps <= 120) ||
    typeof seconds !== 'number' ||
    // Match the worker's tolerance for fractional frame rates at the one-minute limit.
    !(seconds > 0 && seconds <= 60.1)
  )
    throw Error('本机后期未返回有效的分辨率、帧率或时长。')
  const clip = { video, width, height, seconds, fps }
  if (!keep) return clip
  if (
    !faceReport ||
    ![faceReport.tracks, faceReport.frames, faceReport.faces, faceReport.skipped].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    throw Error('KEEP 未返回有效的人脸修复报告，请更新本机组件。')
  // Never forward other worker metadata (local paths, logs or frame data).
  const { tracks, frames, faces, skipped } = faceReport
  return { ...clip, faceReport: { tracks, frames, faces, skipped } }
}

function checkedMouth(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('嘴部定位格式不正确。')
  const { x, y, width } = value as Record<string, unknown>
  if (
    typeof x !== 'number' ||
    !(x > 0 && x < 1) ||
    typeof y !== 'number' ||
    !(y > 0 && y < 1) ||
    typeof width !== 'number' ||
    !(width >= 0.01 && width <= 0.45) ||
    x - width / 2 < 0 ||
    x + width / 2 > 1
  )
    throw Error('嘴部定位超出范围。请在画面内标记嘴唇，宽度为画面宽度的 1% 至 45%。')
  return { x, y, width }
}

export function checkedRanges(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 24)
    throw Error('口型检查需要 1 至 24 段对白。')
  let last = 0,
    total = 0
  return input.map((row) => {
    const { start, end, mouth, stylized, anchors = [] } = row ?? {}
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !(last <= start && start < end && end <= 30) ||
      !Array.isArray(anchors) ||
      (total += anchors.length) > 48
    )
      throw Error('口型检查时间段无效。')
    last = end
    let prev = -1
    return {
      start,
      end,
      stylized: stylized === true,
      mouth: mouth === undefined ? undefined : checkedMouth(mouth),
      anchors: anchors.map((point) => {
        const time = point?.time
        if (typeof time !== 'number' || !(time >= start && time < end && time > prev))
          throw Error('嘴部定位时间无效。')
        prev = time
        return { ...checkedMouth(point), time }
      }),
    }
  })
}

function checkedWords(words: WorkerResult['words']) {
  if (!Array.isArray(words) || !words.length || words.length > 4000) throw Error('未收到有效的逐词对齐结果。')
  let previous = 0
  return words.map((word) => {
    const { text, start, end } = word ?? {}
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 4000 ||
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !(previous <= start && start < end && end <= 120)
    )
      throw Error('逐词对齐结果的时间或文本无效。')
    previous = end
    return { text, start, end }
  })
}

export async function soundRequest(data: Record<string, unknown>, signal: AbortSignal) {
  signal.throwIfAborted()
  const { kind, text, voice, seconds, prompt } = data
  if (
    kind !== 'speech' &&
    kind !== 'sync' &&
    kind !== 'music' &&
    kind !== 'postprocess' &&
    kind !== 'timing' &&
    kind !== 'align'
  )
    throw Error('未知的本机制作任务。')
  const args: Record<string, unknown> = {}
  let worker: Worker = kind === 'align' ? 'speech' : kind
  let reference: Buffer | undefined
  if (kind === 'speech') {
    if (typeof text !== 'string' || !text.trim() || text.length > 600)
      throw Error('请输入 1 至 600 字的台词或旁白。')
    args.text = text.trim()
    if (data.instruct !== undefined) {
      const { instruct } = data
      if (
        typeof instruct !== 'string' ||
        !instruct.trim() ||
        instruct.length > 400 ||
        instruct.includes('\0')
      )
        throw Error('表演指令需为 1 至 400 字。')
      if (data.reference !== undefined || typeof voice !== 'string' || !qwenVoices.has(voice))
        throw Error('表演指令仅支持千问预设音色，请保留原音色并取消指令。')
      args.instruct = instruct.trim()
    }
    if (data.design !== undefined) {
      const { design } = data
      if (
        typeof design !== 'string' ||
        design.length > 80 ||
        design.includes('\0') ||
        !/[\p{L}\p{N}]/u.test(design)
      )
        throw Error('声线描述需为 1 至 80 字。')
      if (!args.instruct || data.referenceText !== undefined)
        throw Error('声线设计需要表演指令，且不能使用参考音频。')
      args.design = design.trim()
    }
    if (data.reference !== undefined) {
      reference = referenceWav(data.reference)
      const { referenceText = '' } = data
      if (typeof referenceText !== 'string' || referenceText.length > 600)
        throw Error('参考音频原文最多 600 字。')
      args.referenceText = referenceText.trim()
    } else {
      if (data.referenceText || typeof voice !== 'string') throw Error('请选择预设音色或提供授权参考音频。')
      if (kokoroVoices.has(voice)) worker = 'kokoro'
      else if (!qwenVoices.has(voice)) throw Error('请选择有效的预设音色。')
      args.voice = voice
    }
  } else if (kind === 'align') {
    if (typeof text !== 'string' || !text.trim() || text.length > 4000 || !/[\p{L}\p{N}]/u.test(text))
      throw Error('逐词对齐需要 1 至 4000 字的原文。')
    if (data.language !== undefined && data.language !== 'Chinese' && data.language !== 'English')
      throw Error('逐词对齐仅支持中英文。')
    args.text = text.trim()
    args.language = data.language ?? (/\p{Script=Han}/u.test(text) ? 'Chinese' : 'English')
  } else if (kind === 'timing') {
    args.ranges = checkedRanges(data.ranges)
  } else if (kind === 'music') {
    if (
      typeof prompt !== 'string' ||
      !prompt.trim() ||
      prompt.length > 500 ||
      typeof seconds !== 'number' ||
      !Number.isInteger(seconds) ||
      seconds < 10 ||
      seconds > 120
    )
      throw Error('请提供音乐描述和 10 至 120 秒的时长。')
    Object.assign(args, { prompt: prompt.trim(), seconds })
  } else if (kind === 'postprocess') {
    if (typeof data.video !== 'string' || !data.video) throw Error('请先生成本镜头的视频。')
    for (const effect of effects) {
      if (data[effect] !== undefined && typeof data[effect] !== 'boolean')
        throw Error('视频后期选项格式不正确。')
      if (effect === 'restoreFaces' && !data.restoreFaces) continue
      args[effect] = data[effect] === true
    }
    if (args.restoreFaces) {
      const { faceStrength = 0.6 } = data
      if (typeof faceStrength !== 'number' || !(faceStrength >= 0.1 && faceStrength <= 1))
        throw Error('KEEP 修复强度应在 0.1 至 1 之间。')
      args.faceStrength = faceStrength
    } else if (data.faceStrength !== undefined) throw Error('请先启用 KEEP 修脸再选择修复强度。')
    if (!effects.some((effect) => args[effect])) throw Error('请至少选择一项视频后期处理。')
  } else {
    if (!data.audio || !data.video) throw Error('请先生成本镜头的视频和配音。')
    if (data.mouth !== undefined) args.mouth = checkedMouth(data.mouth)
    const { model, start, end, offsetMs } = data
    if (model !== undefined && model !== 'musetalk' && model !== 'latentsync')
      throw Error('不支持的口型模型。')
    if (model === 'latentsync') args.model = model
    if (data.segments !== undefined) {
      if (model !== 'latentsync' || data.mouth !== undefined || start !== undefined || end !== undefined)
        throw Error('分段口型只支持 LatentSync 1.6，请为每段单独指定位置和时间。')
      if (!Array.isArray(data.segments) || !data.segments.length || data.segments.length > 24)
        throw Error('请提供 1 至 24 段画内对白。')
      let previous = 0
      args.segments = data.segments.map((segment: unknown) => {
        if (!segment || typeof segment !== 'object' || Array.isArray(segment))
          throw Error('口型分段格式无效。')
        const { start, end, mouth } = segment as Record<string, unknown>
        if (
          typeof start !== 'number' ||
          typeof end !== 'number' ||
          !(previous <= start && start < end && end <= 30)
        )
          throw Error('口型分段须在 30 秒内按时间排列，不能重叠。')
        previous = end
        return { start, end, mouth: checkedMouth(mouth) }
      })
    }
    if (start !== undefined || end !== undefined) {
      if (typeof start !== 'number' || typeof end !== 'number' || !(0 <= start && start < end && end <= 30))
        throw Error('口型同步时间段无效。')
      Object.assign(args, { start, end })
    }
    if (offsetMs !== undefined) {
      if (typeof offsetMs !== 'number' || !Number.isInteger(offsetMs) || Math.abs(offsetMs) > 300)
        throw Error('口型偏移必须在正负 300 毫秒内。')
      args.offsetMs = offsetMs
    }
  }
  let optional: keyof typeof speechComponents | undefined
  if (kind === 'align') optional = 'align'
  else if (args.design) optional = 'design'
  else if (args.instruct) optional = 'instructed'
  else if (reference) optional = 'clone'
  const required = optional ? speechComponents[optional] : missing(worker).detail
  if (!installed(worker)) throw Error(args.restoreFaces ? missingKeep : required)
  const work = async (deadline: AbortSignal) => {
    const state = await invoke(worker, 'status', {}, deadline)
    if (kind === 'sync' && args.model === 'latentsync' && state.latentsync?.ready !== true)
      throw Error(state.latentsync?.detail || '未安装 LatentSync 1.6，请运行 npm run local:latentsync。')
    if (args.segments && state.segmented !== true)
      throw Error('当前本地工具不支持分段口型，请更新组件目录的脚本并刷新。')
    if (args.restoreFaces && state.restoreFaces !== true) throw Error(missingKeep)
    if (optional ? state[optional]?.ready !== true : !state.ready) throw Error(required)
    if (kind === 'postprocess') {
      const unavailable = effects.filter((effect) => args[effect] && state[effect] !== true)
      if (unavailable.length)
        throw Error(
          unavailable.map((effect) => effectNames[effect]).join('、') +
            '未就绪，请运行 npm run local:postprocess 或取消勾选。',
        )
    }
    const dir = join(local, 'jobs')
    await mkdir(dir, { recursive: true })
    const job = await mkdtemp(join(dir, (kind === 'timing' ? 'sync' : kind) + '-'))
    try {
      if (kind === 'align') {
        const audio = join(job, 'speech.wav')
        await writeFile(audio, decode(data.audio, 'audio'), { flag: 'wx' })
        const result = await invoke('speech', 'align', { ...args, audio }, deadline)
        return { words: checkedWords(result.words) }
      }
      if (reference) {
        const file = join(job, 'reference.wav')
        await writeFile(file, reference, { flag: 'wx' })
        args.reference = file
      }
      const video = kind === 'sync' || kind === 'postprocess' || kind === 'timing'
      if (video) {
        const clip = decode(data.video, 'video')
        const input = join(job, clip.toString('ascii', 4, 8) === 'ftyp' ? 'input.mp4' : 'input.webm')
        await writeFile(input, clip)
        if (kind === 'sync' || kind === 'timing') {
          const wav = join(job, 'speech.wav')
          await writeFile(wav, decode(data.audio, 'audio'))
          Object.assign(args, { video: input, audio: wav })
        } else args.input = input
      }
      const output = join(job, video ? 'output.mp4' : 'output.wav')
      // CPU-only speech and deflickering do not need ComfyUI to unload its models.
      if (
        worker !== 'kokoro' &&
        worker !== 'timing' &&
        (kind !== 'postprocess' || args.restoreFaces || args.upscale || args.interpolate)
      )
        await Promise.all([releaseManagedH3(), releaseManagedModels()])
      const result = await invoke(worker, 'run', { ...args, output }, deadline)
      if (kind === 'timing') {
        if (
          !result.timing ||
          !['aligned', 'corrected', 'uncertain', 'rejected'].includes(result.timing.state)
        )
          throw Error('未收到有效的口型复测结果。')
        if (result.timing.state !== 'corrected') return result.timing
      }
      const info = await stat(output).catch(() => null)
      if (
        !info?.isFile() ||
        info.size < 44 ||
        info.size > 128 * 1024 ** 2 ||
        realpathSync(output) !== join(realpathSync(job), video ? 'output.mp4' : 'output.wav')
      )
        throw Error('本地组件没有生成有效的媒体文件。')
      const bytes = await readFile(output)
      if (
        video
          ? bytes.toString('ascii', 4, 8) !== 'ftyp'
          : bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE'
      )
        throw Error('本地生成的媒体文件格式错误。')
      const url = (video ? 'data:video/mp4;base64,' : 'data:audio/wav;base64,') + bytes.toString('base64')
      return kind === 'timing'
        ? { ...result.timing, video: url }
        : kind === 'postprocess'
          ? postprocessedClip(url, result, args.restoreFaces === true)
          : url
    } finally {
      await rm(job, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  return renderLocal(signal, () => withDeadline(signal, limits[kind], tasks[kind], work))
}
