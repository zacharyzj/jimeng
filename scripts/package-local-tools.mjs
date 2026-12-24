import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

assert.equal(process.platform, 'win32', '本机组件安装工具包需要在 Windows 上生成。')
const root = fileURLToPath(new URL('../', import.meta.url))
const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
const project = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const { version } = project
assert.match(version, /^\d+\.\d+\.\d+$/, '请使用 x.y.z 格式的版本号。')
const folder = 'MuxuStudio-' + version + '-local-tools'
const zip = folder + '.zip'

// Do not copy the project's dependencies, other scripts, local runtimes or caches.
const scripts = {}
for (const name of [
  'comfy:setup',
  'comfy:14b',
  'comfy:lightx2v',
  'comfy:s2v',
  'comfy:images',
  'local:speech',
  'local:kokoro',
  'local:sync',
  'local:latentsync',
  'local:music',
  'local:postprocess',
  'local:keep',
  'local:link',
]) {
  const command = project.scripts[name]
  assert.ok(typeof command === 'string' && command.trim(), '缺少安装命令 ' + name)
  scripts[name] = command
}
const manifest = { name: 'jimeng-studio', type: 'module', version, scripts }
const files = new Map([['package.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n')]])
for (const name of [
  'scripts/setup-comfy.mjs',
  'scripts/comfy-gguf.mjs',
  'scripts/wan-s2v-weights.mjs',
  'scripts/comfy-image-files.mjs',
  'scripts/setup-local.mjs',
  'scripts/setup-postprocess.mjs',
  'scripts/setup-keep.mjs',
  'scripts/link-local.mjs',
  'scripts/qwen-tts.py',
  'scripts/kokoro.py',
  'scripts/musetalk.py',
  'scripts/lip_timing.py',
  'scripts/face_match.py',
  'scripts/setup-latentsync.py',
  'scripts/latent_worker.py',
  'docs/lip-sync-workflows.md',
  'scripts/ace-music.py',
  'scripts/postprocess.py',
  'scripts/deflicker.py',
  'scripts/keep_faces.py',
  'scripts/keep_tracking.py',
  'scripts/keep_setup.py',
  'docs/qwen-tts.md',
  'docs/kokoro.md',
  'docs/musetalk.md',
  'docs/ace-music.md',
  'docs/postprocess.md',
  'docs/keep.md',
  'docs/local-video-iterations.md',
  'docs/local-tools.md',
]) {
  const source = join(root, name)
  assert.ok((await lstat(source)).isFile(), '需要常规文件 ' + name)
  const data = await readFile(source)
  assert.ok(data.length, '文件不能为空 ' + name)
  files.set(name === 'docs/local-tools.md' ? 'README.md' : name, data)
}

await mkdir(join(root, 'release'), { recursive: true })
const release = await realpath(join(root, 'release'))
const prefix = '.local-tools-'
const stage = await mkdtemp(join(release, prefix))
const call = (...args) => execFileSync(tar, args, { cwd: stage, windowsHide: true })
try {
  const members = []
  for (const [name, data] of files) {
    const member = folder + '/' + name
    const path = join(stage, member)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data, { flag: 'wx' })
    members.push(member)
  }
  // Name each member explicitly. Even an unexpected file in staging cannot enter the ZIP.
  call('-a', '-c', '-f', zip, ...members)
  const entries = call('-tf', zip).toString('utf8').trimEnd().split(/\r?\n/)
  assert.deepEqual(entries.sort(), members.sort(), '安装包文件清单不符。')
  for (const [name, data] of files) {
    const bytes = call('-xOf', zip, folder + '/' + name)
    assert.ok(data.equals(bytes), '安装包文件内容不符 ' + name)
  }
  const candidate = join(stage, zip)
  const digest = createHash('sha256')
    .update(await readFile(candidate))
    .digest('hex')
  const output = join(release, zip)
  await writeFile(candidate + '.sha256', digest + '  ' + zip + '\n')
  await rename(candidate, output)
  await rename(candidate + '.sha256', output + '.sha256')
  console.log('已生成 ' + output + '，已逐一校验 ' + files.size + ' 个文件。')
} finally {
  const directory = await realpath(stage)
  assert.equal(dirname(directory), release)
  assert.ok(basename(directory).startsWith(prefix))
  await rm(directory, { recursive: true, force: true, maxRetries: 6 })
}
