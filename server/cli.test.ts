import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import sea from 'node:sea'
import { test } from 'node:test'
import { cliStatus } from './cli.ts'

test(
  'Windows SEA resolves npm CLIs only with a separate Node executable',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'muxu-cli-'))
    const { PATH } = process.env
    const host = process.execPath
    t.after(async () => {
      process.execPath = host
      if (PATH === undefined) delete process.env.PATH
      else process.env.PATH = PATH
      await rm(root, { recursive: true, force: true })
    })
    t.mock.method(sea, 'isSea', () => true)
    // Gemini's status check only inspects the installation. None of the fake
    // executables below are launched, and PATH excludes real CLI installations.
    const npm = join(root, '模拟 npm')
    const script = join(npm, 'node_modules/@google/gemini-cli/bundle/gemini.js')
    await mkdir(dirname(script), { recursive: true })
    await writeFile(script, '')
    process.execPath = join(root, 'node.exe')
    await writeFile(process.execPath, '')
    process.env.PATH = [root, npm].join(delimiter)
    assert.equal((await cliStatus('gemini')).cli, false)

    const runtime = join(root, '独立 Node')
    await mkdir(runtime)
    await writeFile(join(runtime, 'node.exe'), '')
    process.env.PATH += delimiter + runtime
    assert.equal((await cliStatus('gemini')).cli, true)

    process.env.PATH = npm
    await writeFile(join(npm, 'gemini.exe'), '')
    assert.equal((await cliStatus('gemini')).cli, true)
  },
)
