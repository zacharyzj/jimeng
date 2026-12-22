import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { registeredRoot } from './component-root.ts'

test('桌面服务只使用明确登记的本机组件目录', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), '幕序 注册验证-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, '组件 目录')
  const file = join(dir, 'local-components.json')
  const register = (path: string) => writeFile(file, JSON.stringify({ format: 1, root: path }))
  assert.equal(registeredRoot(), '')
  assert.equal(registeredRoot(dir), '')
  await writeFile(file, 'invalid')
  assert.equal(registeredRoot(dir), '')
  for (const path of ['.', '..', '\\\\server\\remote', 'https://example.org', 'C:relative']) {
    await register(path)
    assert.equal(registeredRoot(dir), '')
  }
  await register(root)
  assert.equal(registeredRoot(dir), '')
  await mkdir(join(root, 'scripts'), { recursive: true })
  await mkdir(join(root, '.local'))
  await writeFile(join(root, 'package.json'), '{"name":"jimeng-studio"}')
  assert.equal(registeredRoot(dir), '')
  await writeFile(join(root, 'scripts', 'link-local.mjs'), '')
  assert.equal(registeredRoot(dir), root)
})
