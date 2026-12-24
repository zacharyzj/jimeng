import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { componentRoot } from './component-root.ts'
import { wan14Files, wanFiles } from './comfy-workflow.ts'
import { soundFiles } from './wan-sound.ts'
import { imageFiles } from './comfy-image-workflow.ts'

// The desktop launcher uses only a registered installation. Separately
// running ComfyUI services are detected without changing their lifecycle.
const home = componentRoot ? join(componentRoot, '.local', 'ComfyUI_windows_portable') : ''
const python = join(home, 'python_embeded', 'python.exe')
const comfy = join(home, 'ComfyUI')
let managed: ChildProcess | undefined
let managedPort = 8188

// These pins are bundled into the desktop executable. Never trust a manifest,
// a loader name or an installer script in the registered directory at launch.
const loader = 'muxu_gguf'
export const ggufPins = Object.freeze({
  '__init__.py': 'a1b5ad034d447c3eca57518b8f0fd0383936cc9e4b85d539108fbd7bec312c19',
  '6ea2651e7df66d7585f6ffee804b20e92fb38b8a.zip':
    'aad273a0b774684285b4496f6edff7e2293bd29d71ef89926d6861bfdf4947ac',
  'gguf-0.19.0-py3-none-any.whl': '70bcd10edfe697fb2dad6e40af2234b9d8ece9a41a99761405121ebda1c3c1cd',
})

export function verifiedFiles(directory: string, pins: Readonly<Record<string, string>>) {
  try {
    if (!lstatSync(directory).isDirectory()) return false
    const entries = readdirSync(directory)
    if (entries.includes('__pycache__') && !lstatSync(join(directory, '__pycache__')).isDirectory())
      return false
    if (entries.filter((name) => name !== '__pycache__').length !== Object.keys(pins).length) return false
    return Object.entries(pins).every(([name, hash]) => {
      const path = join(directory, name)
      const file = lstatSync(path)
      return (
        file.isFile() &&
        file.size <= 512 * 1024 &&
        createHash('sha256').update(readFileSync(path)).digest('hex') === hash
      )
    })
  } catch {
    return false
  }
}

function verifiedLoader(dir: string) {
  // ComfyUI matches the allowlist by basename across *all* custom node
  // roots. A user-supplied paths file could introduce a second copy.
  const nodes = join(dir, 'custom_nodes')
  if (!existsSync(join(nodes, loader)) || existsSync(join(dir, 'extra_model_paths.yaml'))) return false
  try {
    return lstatSync(nodes).isDirectory() && verifiedFiles(join(nodes, loader), ggufPins)
  } catch {
    return false
  }
}

export function installed(only14 = false) {
  if (!home || !existsSync(python) || !existsSync(join(comfy, 'main.py'))) return false
  return hasComfyModels(join(comfy, 'models'), verifiedLoader(comfy), only14)
}

function hasSoundModel(models: string) {
  return [
    join(models, 'diffusion_models', soundFiles.unet),
    join(models, 'text_encoders', soundFiles.clip),
    join(models, 'vae', soundFiles.vae),
    join(models, 'audio_encoders', soundFiles.audio),
    join(models, 'loras', soundFiles.fast),
  ].every(existsSync)
}
export function soundProfileAvailable() {
  return (
    !managed &&
    !!home &&
    existsSync(python) &&
    existsSync(join(comfy, 'main.py')) &&
    hasSoundModel(join(comfy, 'models'))
  )
}
export function hasComfyModels(models: string, gguf: boolean, only14 = false) {
  const complete = (files: { clip: string; vae: string }, ...unets: string[]) =>
    [
      join(models, 'vae', files.vae),
      join(models, 'text_encoders', files.clip),
      ...unets.map((name) => join(models, 'diffusion_models', name)),
    ].every(existsSync)
  return (
    (!only14 && [wanFiles, ...Object.values(imageFiles)].some((files) => complete(files, files.unet))) ||
    (!only14 && hasSoundModel(models)) ||
    (gguf && complete(wan14Files, wan14Files.high, wan14Files.low))
  )
}

export function comfyArgs(dir: string, port = 8188, sound = false) {
  if (port !== 8188 && port !== 8000) throw Error('ComfyUI 端口仅支持 8188 或 8000。')
  const args = [
    '-s',
    '-B',
    '-u',
    join(dir, 'main.py'),
    '--windows-standalone-build',
    '--listen',
    '127.0.0.1',
    '--port',
    String(port),
    '--disable-auto-launch',
    '--disable-assets',
    '--disable-all-custom-nodes',
    '--offline',
    '--disable-metadata',
    '--lowvram',
    '--disable-dynamic-vram',
    '--disable-async-offload',
    '--reserve-vram',
    sound ? '4.5' : '1.5',
    ...(sound ? ['--disable-cuda-malloc'] : []),
    '--cache-none',
    '--disable-pinned-memory',
  ]
  if (verifiedLoader(dir)) {
    // A manual ComfyUI run may leave bytecode beside the loader. -B stops
    // writes only. Redirect reads under a regular file where no cache can exist.
    const path = join(dir, 'custom_nodes', loader)
    if (existsSync(join(path, '__pycache__')))
      args.unshift('-X', 'pycache_prefix=' + join(path, '__init__.py'))
    args.push('--whitelist-custom-nodes', loader)
  }
  if (port !== 8188) {
    // A second instance shares read-only models, not jobs, SQLite or Comfy's
    // startup cleanup of temp files. Comfy appends "temp" to --temp-directory.
    const privateRoot = join(dir, '..', '..', 'comfy-instance-' + port)
    mkdirSync(privateRoot, { recursive: true })
    if (!lstatSync(privateRoot).isDirectory()) throw Error('备用实例目录不能是链接。')
    for (const kind of ['user', 'input', 'output', 'temp']) {
      const path = join(privateRoot, kind)
      mkdirSync(path, { recursive: true })
      if (!lstatSync(path).isDirectory()) throw Error('备用实例目录不能是链接。')
      args.push('--' + kind + '-directory', kind === 'temp' ? privateRoot : path)
    }
    args.push('--database-url', 'sqlite:///:memory:')
  }
  return args
}

export function comfyEnvironment() {
  // Avoid passing model credentials, external proxy settings and tool hooks.
  const env: NodeJS.ProcessEnv = { PYTHONUTF8: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' }
  for (const name of [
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
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return env
}

export function launchComfy(background: boolean, port = 8188, sound = false) {
  if (!installed()) throw Error('请先安装本机图片或视频模型，桌面版需运行 npm run local:link 并重启。')
  if (managed && managedPort !== port) throw Error('请等当前任务完成后重启幕序，让本机 ComfyUI 加载新节点。')
  if (managed) return managed
  const log = background ? openSync(join(home, '..', 'comfy.log'), 'a') : undefined
  try {
    const child = spawn(python, comfyArgs(comfy, port, sound), {
      cwd: home,
      env: comfyEnvironment(),
      windowsHide: true,
      stdio: log === undefined ? 'inherit' : ['ignore', log, log],
    })
    managed = child
    managedPort = port
    const close = () => {
      if (managed === child) managed = undefined
    }
    child.once('close', close)
    child.once('error', close)
    return child
  } finally {
    if (log !== undefined) closeSync(log)
  }
}

export async function releaseManagedModels() {
  if (!managed?.pid || managed.exitCode !== null) return
  await fetch('http://127.0.0.1:' + managedPort + '/free', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unload_models: true, free_memory: true }),
  })
    .then((r) => r.body?.cancel())
    .catch(() => {})
}

process.once('exit', () => {
  managed?.kill()
})
