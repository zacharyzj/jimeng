import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { comfyArgs, ggufPins, hasComfyModels, verifiedFiles } from './comfy-service.ts'
import { wan14Files, wanFiles } from './comfy-workflow.ts'

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'muxu-comfy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'portable', 'ComfyUI')
  const loader = join(dir, 'custom_nodes', 'muxu_gguf')
  await mkdir(loader, { recursive: true })
  return { root, dir, loader }
}

test('服务端内置指纹匹配固定提交、wheel 和安装器入口，导入安装器不会下载或启动服务', async () => {
  const { bootstrap, downloads, ggufFolder } = await import(
    new URL('../scripts/comfy-gguf.mjs', import.meta.url).href
  )
  assert.equal(ggufFolder, 'muxu_gguf')
  const pins: Record<string, string> = { '__init__.py': createHash('sha256').update(bootstrap).digest('hex') }
  for (const item of downloads) {
    assert.ok(
      ['https://codeload.github.com', 'https://files.pythonhosted.org'].includes(new URL(item.url).origin),
    )
    assert.match(item.sha256, /^[a-f0-9]{64}$/)
    pins[item.file] = item.sha256
  }
  assert.deepEqual(pins, ggufPins)
  assert.match(bootstrap, /NODE_CLASS_MAPPINGS = {"UnetLoaderGGUF": UnetLoaderGGUF}/)
})

test('白名单校验拒绝缺件、内容变更和额外脚本，保留原版 ComfyUI 的缓存目录', async (t) => {
  const { loader, dir } = await fixture(t)
  const name = '__init__.py'
  const path = join(loader, name)
  const pins = { [name]: createHash('sha256').update('expected').digest('hex') }
  assert.equal(verifiedFiles(loader, pins), false)
  await writeFile(path, 'expected')
  assert.equal(verifiedFiles(loader, pins), true)
  await mkdir(join(loader, '__pycache__'))
  await writeFile(join(loader, '__pycache__', '__init__.cpython-313.pyc'), 'ignored')
  assert.equal(verifiedFiles(loader, pins), true)
  await writeFile(path, 'modified')
  assert.equal(verifiedFiles(loader, pins), false)
  await writeFile(path, 'expected')
  await writeFile(join(loader, 'prestartup_script.py'), 'unexpected')
  assert.equal(verifiedFiles(loader, pins), false)
  const args = comfyArgs(dir)
  assert.ok(args.includes('--disable-all-custom-nodes'))
  assert.ok(!args.includes('--whitelist-custom-nodes'))
})

test('A14B 需要两套噪声权重与已验证加载器，5B 独立可用', async (t) => {
  const { dir } = await fixture(t)
  const models = join(dir, 'models')
  for (const folder of ['diffusion_models', 'text_encoders', 'vae'])
    await mkdir(join(models, folder), { recursive: true })
  await writeFile(join(models, 'text_encoders', wan14Files.clip), '')
  await writeFile(join(models, 'vae', wan14Files.vae), '')
  await writeFile(join(models, 'diffusion_models', wan14Files.high), '')
  assert.equal(hasComfyModels(models, true), false)
  await writeFile(join(models, 'diffusion_models', wan14Files.low), '')
  assert.equal(hasComfyModels(models, true), true)
  assert.equal(hasComfyModels(models, true, true), true)
  assert.equal(hasComfyModels(models, false), false)
  await writeFile(join(models, 'diffusion_models', wanFiles.unet), '')
  assert.equal(hasComfyModels(models, false), false)
  await writeFile(join(models, 'vae', wanFiles.vae), '')
  assert.equal(hasComfyModels(models, false), true)
  assert.equal(hasComfyModels(models, false, true), false)
})

test('默认仍是本机 8188，备用 8000 独立目录与内存数据库，不开放其他端口', async (t) => {
  const { root, dir } = await fixture(t)
  const primary = comfyArgs(dir)
  const second = comfyArgs(dir, 8000)
  const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1]
  for (const args of [primary, second]) {
    assert.equal(value(args, '--listen'), '127.0.0.1')
    assert.ok(args.includes('--offline') && args.includes('--disable-all-custom-nodes'))
    assert.ok(!args.includes('--whitelist-custom-nodes'))
    assert.ok(args.includes('-B'))
  }
  assert.equal(value(primary, '--port'), '8188')
  assert.ok(!primary.includes('--user-directory') && !primary.includes('--database-url'))
  assert.equal(value(second, '--port'), '8000')
  assert.equal(value(second, '--database-url'), 'sqlite:///:memory:')
  const isolated = join(root, 'comfy-instance-8000')
  for (const name of ['input', 'output', 'user'])
    assert.equal(value(second, '--' + name + '-directory'), join(isolated, name))
  assert.equal(value(second, '--temp-directory'), isolated)
  assert.throws(() => comfyArgs(dir, 8190), /端口/)
})
