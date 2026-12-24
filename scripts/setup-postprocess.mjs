import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const python = join(root, '.local', 'ComfyUI_windows_portable', 'python_embeded', 'python.exe')
const [mode = 'setup', ...args] = process.argv.slice(2)
function run(file, ...argv) {
  const child = spawnSync(file, argv, { windowsHide: true, cwd: root, stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status || 1)
}
if (!existsSync(python)) {
  if (mode === 'setup') run(process.execPath, join(root, 'scripts', 'setup-comfy.mjs'), 'runtime')
  else {
    const detail = '未安装后处理运行环境，请运行 npm run local:postprocess。'
    const missing = {
      ready: false,
      upscale: false,
      interpolate: false,
      deflicker: false,
      restoreFaces: false,
    }
    console.log(JSON.stringify({ ...(mode === 'status' ? missing : { ok: false }), detail }))
    process.exit(mode === 'status' ? 0 : 1)
  }
}
run(python, '-s', '-B', join(root, 'scripts', 'postprocess.py'), mode, ...args)
