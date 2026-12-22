import { spawn } from 'node:child_process'
import fs, { realpathSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { componentRoot as root } from './component-root.ts'
import { releaseManagedModels } from './comfy-service.ts'
import { withDeadline } from './deadline.ts'
import { voices, type SoundTool } from '../src/sound.ts'
import { musicTimeout, speechTimeout, syncTimeout } from '../src/timeouts.ts'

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
const python = join(local, 'python311', 'Scripts', 'python.exe')
const scripts = { speech: 'qwen-tts', sync: 'musetalk', music: 'ace-music' } as const
const labels = { speech: 'Qwen3-TTS', sync: 'MuseTalk', music: 'ACE-Step' }
const tasks = { speech: '本机配音', sync: '本机口型同步', music: '本机背景音乐生成' }
const limits = { speech: speechTimeout, sync: syncTimeout, music: musicTimeout }
const command = (kind: SoundTool) => join(root, 'scripts', scripts[kind] + '.py')
const installed = (kind: SoundTool) => root && fs.existsSync(python) && fs.existsSync(command(kind))
const missing = (kind: SoundTool) => ({
  ready: false,
  detail:
    '在组件目录运行 npm run local:' +
    kind +
    ' 安装 ' +
    labels[kind] +
    '。桌面版首次安装后运行 npm run local:link 并重启。',
})

function invoke(kind: SoundTool, mode: 'status' | 'run', data: object, signal: AbortSignal) {
  return new Promise<{ ready?: boolean; ok?: boolean; detail?: string }>((resolve, reject) => {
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
    const child = spawn(python, ['-s', command(kind), mode], {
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
        const killer = spawn(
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
      out = (out + s).slice(-8192)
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
  return Object.fromEntries(
    await Promise.all(
      (Object.keys(scripts) as SoundTool[]).map(async (kind) => {
        const result = installed(kind)
          ? await invoke(kind, 'status', {}, AbortSignal.timeout(20_000)).catch(() => undefined)
          : undefined
        return [kind, result?.ready ? { ready: true, detail: labels[kind] + ' 已就绪' } : missing(kind)]
      }),
    ),
  )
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

export async function soundRequest(data: Record<string, unknown>, signal: AbortSignal) {
  signal.throwIfAborted()
  const { kind, text, voice, seconds, prompt } = data
  if (kind !== 'speech' && kind !== 'sync' && kind !== 'music') throw Error('未知的本机制作任务。')
  const args: Record<string, unknown> = {}
  if (kind === 'speech') {
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 600 ||
      typeof voice !== 'string' ||
      !Object.hasOwn(voices, voice)
    )
      throw Error('请选择音色并输入 1 至 600 字的台词或旁白。')
    Object.assign(args, { text: text.trim(), voice })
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
  } else if (!data.audio || !data.video) throw Error('请先生成本镜头的视频和配音。')
  if (!installed(kind)) throw Error(missing(kind).detail)
  const work = async (deadline: AbortSignal) => {
    const state = await invoke(kind, 'status', {}, deadline)
    if (!state.ready) throw Error(missing(kind).detail)
    const dir = join(local, 'jobs')
    await mkdir(dir, { recursive: true })
    const job = await mkdtemp(join(dir, kind + '-'))
    try {
      const video = kind === 'sync'
      if (video) {
        const audio = decode(data.audio, 'audio'),
          clip = decode(data.video, 'video')
        const input = join(job, clip.toString('ascii', 4, 8) === 'ftyp' ? 'input.mp4' : 'input.webm')
        const wav = join(job, 'speech.wav')
        await writeFile(input, clip)
        await writeFile(wav, audio)
        Object.assign(args, { video: input, audio: wav })
      }
      const output = join(job, video ? 'output.mp4' : 'output.wav')
      await releaseManagedModels()
      await invoke(kind, 'run', { ...args, output }, deadline)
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
      return (video ? 'data:video/mp4;base64,' : 'data:audio/wav;base64,') + bytes.toString('base64')
    } finally {
      await rm(job, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  return renderLocal(signal, () => withDeadline(signal, limits[kind], tasks[kind], work))
}
