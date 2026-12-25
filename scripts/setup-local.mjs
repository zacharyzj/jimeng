// One unprivileged bootstrap for the independent Windows environments.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const local = join(root, '.local')
const uv = join(local, 'tools', 'bin', 'uv.exe')
const python = join(local, 'python311', 'Scripts', 'python.exe')
const tools = {
  speech: 'qwen-tts',
  kokoro: 'kokoro',
  sync: 'musetalk',
  latentsync: 'setup-latentsync',
  music: 'ace-music',
}
const [target, mode = 'setup', ...options] = process.argv.slice(2)
if (process.platform !== 'win32' || !Object.hasOwn(tools, target) || !['setup', 'status'].includes(mode))
  throw Error('请在 Windows 中选择 speech、kokoro、sync、latentsync 或 music。')
if (
  options.length &&
  !(
    target === 'speech' &&
    mode === 'setup' &&
    options.length === 2 &&
    options[0] === '--part' &&
    ['runtime', 'model', 'clone', 'instructed', 'design', 'align', 'all'].includes(options[1])
  )
)
  throw Error(
    '语音分项安装可用 npm run local:speech -- setup --part runtime|model|clone|instructed|design|align。',
  )
const env = {
  ...process.env,
  UV_CACHE_DIR: join(local, 'uv-cache'),
  UV_PYTHON_INSTALL_DIR: join(local, 'pythons'),
  PYTHONUTF8: '1',
  UV_LINK_MODE: 'hardlink',
}
function call(file, ...args) {
  const p = spawnSync(file, args, { windowsHide: true, cwd: root, stdio: 'inherit', env })
  if (p.error) throw p.error
  if (p.status !== 0) process.exit(p.status || 1)
}
function verify(path, sha) {
  if (createHash('sha256').update(readFileSync(path)).digest('hex') !== sha)
    throw Error('安装文件校验失败 ' + path)
}
if (mode === 'setup') {
  if (!existsSync(uv)) {
    const dir = join(local, 'tools')
    mkdirSync(join(dir, 'bin'), { recursive: true })
    const wheel = join(dir, 'uv-0.14.0.whl')
    call(
      join(process.env.SystemRoot, 'System32', 'curl.exe'),
      '-fsSL',
      '--retry',
      '4',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      '-o',
      wheel,
      'https://files.pythonhosted.org/packages/bf/58/06a44d31faa6c149eb8ff52b5f8788a1a7ab49a99600d648c49c96d0f53d/uv-0.14.0-py3-none-win_amd64.whl',
    )
    verify(wheel, 'bf2aa77b0798ddc74520593c4a89f37deca603761eec08a792587a934f42ecb3')
    call(join(process.env.SystemRoot, 'System32', 'tar.exe'), '-xf', wheel, '-C', dir)
    const file = readdirSync(dir, { recursive: true }).find((n) => n.endsWith('scripts\\uv.exe'))
    if (!file) throw Error('安装包缺少 uv.exe')
    copyFileSync(join(dir, file), uv)
  }
  verify(uv, '6f6a56ca3972fb9cee588969bb47ae8578c8a19e484eb3cb6bea3aeaca8f4646')
  if (!existsSync(python)) call(uv, 'venv', '--python', '3.11', '--managed-python', join(local, 'python311'))
} else if (!existsSync(python)) {
  const missing = { ready: false, detail: '尚未安装本地 Python。' }
  console.log(
    JSON.stringify(
      target === 'speech'
        ? { ...missing, clone: missing, instructed: missing, design: missing, align: missing }
        : missing,
    ),
  )
  process.exit(0)
}
call(python, '-s', join(root, 'scripts', tools[target] + '.py'), mode, ...options)
