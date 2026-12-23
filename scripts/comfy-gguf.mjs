// Optional Wan A14B extension. Use the two pinned upstream ZIPs in place
// (zipimport), without pip, arbitrary archive extraction or site-packages edits.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../.local/', import.meta.url))
const home = join(root, 'ComfyUI_windows_portable')
const comfy = join(home, 'ComfyUI')
const nodes = join(comfy, 'custom_nodes')
const cache = join(root, 'comfy-downloads', 'gguf')
const python = join(home, 'python_embeded', 'python.exe')
const commit = '6ea2651e7df66d7585f6ffee804b20e92fb38b8a'
const wheel = 'gguf-0.19.0-py3-none-any.whl'
export const ggufFolder = 'muxu_gguf'
const destination = join(nodes, ggufFolder)

// Only the diffusion model node is used. Wan's standard CLIPLoader reads
// safetensors, so the optional GGUF tokenizer / protobuf stack is unnecessary.
export const bootstrap = `# Muxu Studio: isolated ComfyUI-GGUF ${commit}
import os
import sys
_base = os.path.dirname(os.path.abspath(__file__))
_wheel = os.path.join(_base, "${wheel}")
__path__.append(os.path.join(_base, "${commit}.zip", "ComfyUI-GGUF-${commit}"))
sys.path.insert(0, _wheel)
try:
    import gguf
    if not gguf.__file__.startswith(_wheel + os.sep):
        raise ImportError("Expected the bundled gguf wheel")
    from .nodes import UnetLoaderGGUF
finally:
    sys.path.remove(_wheel)

NODE_CLASS_MAPPINGS = {"UnetLoaderGGUF": UnetLoaderGGUF}
NODE_DISPLAY_NAME_MAPPINGS = {"UnetLoaderGGUF": UnetLoaderGGUF.TITLE}
`

export const downloads = [
  {
    file: commit + '.zip',
    url: 'https://codeload.github.com/city96/ComfyUI-GGUF/zip/' + commit,
    size: 38051,
    sha256: 'aad273a0b774684285b4496f6edff7e2293bd29d71ef89926d6861bfdf4947ac',
  },
  {
    file: wheel,
    url:
      'https://files.pythonhosted.org/packages/b3/bb/d71d6da82763528c2c2ed6b59a9d6142c6595545a4c448e2085d155e88c2/' +
      wheel,
    size: 118475,
    sha256: '70bcd10edfe697fb2dad6e40af2234b9d8ece9a41a99761405121ebda1c3c1cd',
  },
]
const digest = (data) => createHash('sha256').update(data).digest('hex')

async function fetchPackage(item) {
  const path = join(cache, item.file)
  const cached = existsSync(path)
  if (cached) {
    const stat = await lstat(path)
    assert.ok(stat.isFile() && stat.size === item.size, '缓存文件无效 ' + path)
  }
  const data = cached
    ? await readFile(path)
    : (
        await exec(
          join(process.env.SystemRoot, 'System32', 'curl.exe'),
          [
            '-q',
            '-fsSL',
            '--proto',
            '=https',
            '--proto-redir',
            '=https',
            '--retry',
            '3',
            '--connect-timeout',
            '30',
            '--max-time',
            '120',
            '--max-filesize',
            String(item.size),
            item.url,
          ],
          { windowsHide: true, encoding: 'buffer', maxBuffer: 512 * 1024 },
        )
      ).stdout
  assert.equal(data.length, item.size, '文件不完整 ' + path)
  assert.equal(digest(data), item.sha256, 'SHA256 校验失败 ' + path)
  if (!cached) await writeFile(path, data, { flag: 'wx' })
  return data
}

async function verify(directory) {
  assert.ok((await lstat(directory)).isDirectory(), 'GGUF 安装路径不能是链接')
  const files = [...downloads, { file: '__init__.py', sha256: digest(bootstrap) }]
  const entries = await readdir(directory)
  const bytecode = entries.includes('__pycache__')
  if (bytecode)
    assert.ok((await lstat(join(directory, '__pycache__'))).isDirectory(), 'Python 缓存不能是链接。')
  assert.deepEqual(
    entries.filter((name) => name !== '__pycache__').sort(),
    files.map((f) => f.file).sort(),
    'GGUF 目录含缺失或额外文件',
  )
  for (const { file, sha256 } of files) {
    const path = join(directory, file)
    const stat = await lstat(path)
    assert.ok(stat.isFile() && stat.size <= 512 * 1024, 'GGUF 加载器文件无效 ' + path)
    assert.equal(digest(await readFile(path)), sha256, 'GGUF 加载器校验失败，已保留原文件 ' + path)
  }

  // Offline, CPU-only import probe. Never run main.py, start a server, open
  // a model, or discover other custom nodes as part of the installation.
  const probe = `
import sys, os, importlib.util
from comfy.cli_args import args
args.cpu = True
args.offline = True
args.disable_all_custom_nodes = True
spec = importlib.util.spec_from_file_location("muxu_gguf", os.path.join(sys.argv[1], "__init__.py"))
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
assert list(module.NODE_CLASS_MAPPINGS) == ["UnetLoaderGGUF"]
assert module.UnetLoaderGGUF.RETURN_TYPES == ("MODEL",)
assert list(module.UnetLoaderGGUF.INPUT_TYPES()["required"]) == ["unet_name"]
import torch
for q in (module.gguf.GGMLQuantizationType.Q4_K, module.gguf.GGMLQuantizationType.Q6_K):
    block, size = module.gguf.GGML_QUANT_SIZES[q]
    sample = torch.zeros((1, size), dtype=torch.uint8, device="cpu")
    decoded = module.dequant.dequantize(sample, q, (1, block), dtype=torch.float32)
    assert decoded.shape == (1, block) and decoded.abs().sum().item() == 0
`
  const env = { CUDA_VISIBLE_DEVICES: '', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' }
  for (const name of [
    'SystemRoot',
    'windir',
    'PATH',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'ProgramData',
    'ProgramFiles',
    'ComSpec',
    'SystemDrive',
    'NUMBER_OF_PROCESSORS',
    'PATHEXT',
    'CUDA_PATH',
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  // -B stops writes, not reads. Redirect cache lookups under a verified
  // regular file so Python cannot read bytecode from a previous manual run.
  const bypass = bytecode ? ['-X', 'pycache_prefix=' + join(directory, '__init__.py')] : []
  await exec(python, ['-I', '-B', ...bypass, '-c', probe, directory], {
    cwd: home,
    windowsHide: true,
    timeout: 180_000,
    env,
  })
}

export async function installGGUF() {
  assert.equal(process.platform, 'win32', 'GGUF 安装工具需要 Windows。')
  assert.ok(existsSync(python) && existsSync(join(comfy, 'main.py')), '请先安装 ComfyUI 便携版。')
  for (const dir of [root, home, comfy, nodes])
    assert.ok((await lstat(dir)).isDirectory(), '安装路径不能是链接 ' + dir)
  const cli = await readFile(join(comfy, 'comfy', 'cli_args.py'), 'utf8')
  assert.ok(cli.includes('--whitelist-custom-nodes'), '此 ComfyUI 版本不支持单独启用已校验节点。')
  assert.ok(
    !existsSync(join(comfy, 'extra_model_paths.yaml')),
    '额外模型路径可能引入同名节点，未启用 GGUF。请使用独立便携版。',
  )
  if (existsSync(destination)) {
    await verify(destination)
  } else {
    for (const dir of [join(root, 'comfy-downloads'), cache]) {
      await mkdir(dir, { recursive: true })
      assert.ok((await lstat(dir)).isDirectory(), '下载目录不能是链接 ' + dir)
    }
    const verified = await Promise.all(downloads.map(fetchPackage))
    const stage = await mkdtemp(join(cache, 'loader-'))
    for (const [index, item] of downloads.entries())
      await writeFile(join(stage, item.file), verified[index], { flag: 'wx' })
    await writeFile(join(stage, '__init__.py'), bootstrap, { flag: 'wx' })
    await verify(stage)
    await rename(stage, destination)
  }
  console.log('已校验 ComfyUI-GGUF ' + commit + ' 和 gguf 0.19.0，UnetLoaderGGUF 离线导入及解量化测试通过。')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await installGGUF()
