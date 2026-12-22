import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { componentRoot } from './component-root.ts'
import { wanFiles } from './comfy-workflow.ts'
import { imageFiles } from './comfy-image-workflow.ts'

// The desktop launcher uses only a registered installation. Separately
// running ComfyUI services are detected without changing their lifecycle.
const home = componentRoot ? join(componentRoot, '.local', 'ComfyUI_windows_portable') : ''
const python = join(home, 'python_embeded', 'python.exe')
const app = join(home, 'ComfyUI', 'main.py')
let managed: ChildProcess | undefined

export function installed() {
  const models = join(home, 'ComfyUI', 'models')
  return (
    !!home &&
    existsSync(python) &&
    existsSync(app) &&
    [wanFiles, ...Object.values(imageFiles)].some((files) =>
      [
        join(models, 'diffusion_models', files.unet),
        join(models, 'vae', files.vae),
        join(models, 'text_encoders', files.clip),
      ].every(existsSync),
    )
  )
}

export function launchComfy(background: boolean) {
  if (!installed()) throw Error('请先安装本机图片或视频模型，桌面版需运行 npm run local:link 并重启。')
  if (managed) return managed
  const log = background ? openSync(join(home, '..', 'comfy.log'), 'a') : undefined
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
  try {
    const child = spawn(
      python,
      [
        '-s',
        '-u',
        app,
        '--windows-standalone-build',
        '--listen',
        '127.0.0.1',
        '--port',
        '8188',
        '--disable-auto-launch',
        '--disable-assets',
        '--disable-all-custom-nodes',
        '--offline',
        '--disable-metadata',
        '--lowvram',
        '--disable-dynamic-vram',
        '--disable-async-offload',
        '--reserve-vram',
        '1.5',
        '--cache-none',
        '--disable-pinned-memory',
      ],
      { cwd: home, env, windowsHide: true, stdio: log === undefined ? 'inherit' : ['ignore', log, log] },
    )
    managed = child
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
  await fetch('http://127.0.0.1:8188/free', {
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
