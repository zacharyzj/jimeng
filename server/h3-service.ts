import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { componentRoot } from './component-root.ts'
import { comfyEnvironment } from './comfy-service.ts'
import { h3Files } from './h3-workflow.ts'

export const h3Port = 8191
let managed: ChildProcess | undefined

// Only the existing default Comfy Desktop installation is eligible for
// launching. Never accept a path to Python, YAML, model or node from HTTP.
export function h3Profile() {
  const { LOCALAPPDATA, APPDATA } = process.env
  if (!componentRoot || !LOCALAPPDATA || !APPDATA || !isAbsolute(LOCALAPPDATA) || !isAbsolute(APPDATA)) return
  const base = join(LOCALAPPDATA, 'Comfy-Desktop')
  const cwd = join(base, 'ComfyUI-Installs', 'ComfyUI', 'ComfyUI')
  const python = join(cwd, '.venv', 'Scripts', 'python.exe')
  const models = join(base, 'ComfyUI-Shared', 'models')
  const configs = join(APPDATA, 'Comfy Desktop', 'instance-model-paths')
  try {
    for (const path of [python, join(cwd, 'main.py'), join(cwd, 'comfy_extras', 'nodes_minimax_h3.py')]) {
      if (!lstatSync(path).isFile() || realpathSync(path).toLowerCase() !== path.toLowerCase()) return
    }
    // Reject partial model downloads. These are the four INT8/Turbo release
    // file sizes; the audio VAE is deliberately not required for silent I2V.
    for (const [folder, name, size] of [
      ['diffusion_models', h3Files.unet, 20_970_379_616],
      ['text_encoders', h3Files.clip, 15_687_142_551],
      ['vae', h3Files.vae, 2_811_065_184],
      ['loras', h3Files.turbo, 1_956_193_000],
    ] as const) {
      const stat = lstatSync(join(models, folder, name))
      if (!stat.isFile() || stat.size !== size) return
    }
    for (const filename of readdirSync(configs).sort()) {
      if (!/^inst-\d+\.yaml$/i.test(filename)) continue
      const config = join(configs, filename)
      const stat = lstatSync(config)
      if (!stat.isFile() || stat.size > 128 * 1024) continue
      const yaml = readFileSync(config, 'utf8')
      const root = /^\s*base_path:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(yaml)?.[1]
      if (root && normalize(root).toLowerCase() === models.toLowerCase()) return { cwd, python, config }
    }
  } catch {
    // Desktop or one of its model components has not yet been installed.
  }
}

export function h3Args(config: string, root: string) {
  return [
    '-s',
    '-B',
    '-u',
    'main.py',
    '--listen',
    '127.0.0.1',
    '--port',
    String(h3Port),
    '--offline',
    '--disable-auto-launch',
    '--disable-assets',
    '--disable-all-custom-nodes',
    '--disable-metadata',
    '--extra-model-paths-config',
    config,
    '--user-directory',
    join(root, 'user'),
    '--input-directory',
    join(root, 'input'),
    '--output-directory',
    join(root, 'output'),
    '--temp-directory',
    join(root, 'scratch'),
    '--database-url',
    'sqlite:///:memory:',
  ]
}

export function launchH3() {
  if (managed) return managed
  const profile = h3Profile()
  if (!profile) throw Error('未找到完整的 Comfy Desktop、MiniMax H3 节点和 INT8 Turbo 权重。')
  const root = join(componentRoot!, '.local', 'comfy-instance-' + h3Port)
  for (const kind of ['', 'user', 'input', 'output', 'scratch']) {
    const path = join(root, kind)
    mkdirSync(path, { recursive: true })
    if (!lstatSync(path).isDirectory()) throw Error('H3 独立实例目录不能是链接。')
  }
  const log = openSync(join(root, 'comfy.log'), 'a')
  try {
    const child = spawn(profile.python, h3Args(profile.config, root), {
      cwd: profile.cwd,
      env: comfyEnvironment(),
      windowsHide: true,
      stdio: ['ignore', log, log],
    })
    managed = child
    function close() {
      if (managed === child) managed = undefined
    }
    child.once('error', close)
    child.once('close', close)
    return child
  } finally {
    closeSync(log)
  }
}

// This service has a separate allocator. Release idle H3 weights before
// starting the next Wan, image or audio task in another process.
export async function releaseManagedH3() {
  if (!managed?.pid || managed.exitCode !== null) return
  const origin = 'http://127.0.0.1:' + h3Port
  const options = { redirect: 'error' as const, signal: AbortSignal.timeout(8000) }
  try {
    const q = await fetch(origin + '/queue', options).then((r) => r.json())
    if (q.queue_running?.length !== 0 || q.queue_pending?.length !== 0) return
    const r = await fetch(origin + '/free', {
      ...options,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
    })
    await r.body?.cancel()
  } catch {
    /* A stopped instance has nothing to unload. */
  }
}

// Never stop a pre-existing Desktop service or a service on another port.
process.once('exit', () => {
  managed?.kill()
})
