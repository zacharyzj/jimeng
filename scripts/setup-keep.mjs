import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const python = join(root, '.local', 'ComfyUI_windows_portable', 'python_embeded', 'python.exe')
const [mode = 'setup', ...extra] = process.argv.slice(2)
if (extra.length || !['setup', 'status', 'verify'].includes(mode))
  throw Error('用法 npm run local:keep -- [setup|status|verify]')
function run(file, ...argv) {
  const child = spawnSync(file, argv, { windowsHide: true, cwd: root, stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status || 1)
}
if (!existsSync(python)) {
  if (mode === 'setup') run(process.execPath, join(root, 'scripts', 'setup-comfy.mjs'), 'runtime')
  else {
    console.log(JSON.stringify({ ready: false, detail: '未安装便携 Python，请运行 npm run local:keep。' }))
    process.exit(mode === 'status' ? 0 : 1)
  }
}
run(python, '-s', '-B', join(root, 'scripts', 'keep_setup.py'), mode)
