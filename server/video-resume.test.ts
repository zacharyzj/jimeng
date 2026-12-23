import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { clearVideoDownload, downloadVideo } from './video-output.ts'

const mp4 = Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431', 'hex')
const original = Buffer.concat([mp4, Buffer.alloc(16384, 1)])
const changed = Buffer.concat([mp4, Buffer.alloc(16384, 2)])
const offset = 2048
const range = 'bytes=' + offset + '-'
const tag = '"private-opaque-tag"'
const asData = (body: Buffer) => 'data:video/mp4;base64,' + body.toString('base64')

type Scenario =
  'resume' | 'ignore' | 'bad-start' | 'new-tag' | 'reject' | 'weak' | 'damaged' | 'oversize' | 'new-object'

async function fixture(t: TestContext, scenario: Scenario) {
  const dir = await mkdtemp(join(tmpdir(), 'muxu-video-range-'))
  const file = join(dir, 'job')
  const calls: { range?: string; etag?: string | string[]; auth?: string; cookie?: string }[] = []
  const server = createServer((req, res) => {
    calls.push({
      range: req.headers.range,
      etag: req.headers['if-range'],
      auth: req.headers.authorization,
      cookie: req.headers.cookie,
    })
    if (scenario === 'oversize') {
      res.writeHead(200, { ETag: tag, 'Content-Length': 150 * 1024 * 1024 + 1 }).end(mp4)
      return
    }
    if (calls.length === 1) {
      res.writeHead(200, { ETag: scenario === 'weak' ? 'W/' + tag : tag, 'Content-Length': original.length })
      res.write(original.subarray(0, offset))
      // Disconnect after the client has received a real prefix.
      setTimeout(() => res.destroy(), 100)
      return
    }
    if (req.headers.range === 'bytes=0-0') {
      res
        .writeHead(206, { ETag: tag, 'Content-Range': 'bytes 0-0/' + original.length })
        .end(original.subarray(0, 1))
      return
    }
    if (!req.headers.range || scenario === 'ignore') {
      res.writeHead(200, { ETag: '"version-two"', 'Content-Length': changed.length }).end(changed)
      return
    }
    if (scenario === 'reject') {
      res.writeHead(416).end()
      return
    }
    const start = scenario === 'bad-start' ? offset - 1 : offset
    res
      .writeHead(206, {
        ETag: scenario === 'new-tag' ? '"version-two"' : tag,
        'Content-Range': 'bytes ' + start + '-' + (original.length - 1) + '/' + original.length,
        'Content-Length': original.length - start,
      })
      .end(original.subarray(start))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  t.after(async () => {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
    clearVideoDownload(file)
    await rm(dir, { recursive: true, force: true })
  })
  const get = (download = downloadVideo) =>
    download(
      origin +
        '/private-download.mp4?sig=private-signature-' +
        calls.length +
        (scenario === 'new-object' ? '&file=' + calls.length : ''),
      origin + '/v1',
      AbortSignal.timeout(5000),
      file,
    )
  return { dir, file, calls, get }
}

test('视频断线后仅下载剩余字节，签名可以刷新，磁盘未写入链接、签名或原始 ETag', async (t) => {
  const { dir, file, calls, get } = await fixture(t, 'resume')
  await assert.rejects(get(), (e: Error) => !e.message.includes('private'))
  assert.deepEqual(await readFile(file + '.part'), original.subarray(0, offset))
  assert.doesNotMatch(await readFile(file + '.part.json', 'utf8'), /private|127\.0\.0\.1|http:/)
  assert.equal(await get(), asData(original))
  assert.deepEqual(calls, [
    { range: undefined, etag: undefined, auth: undefined, cookie: undefined },
    { range, etag: tag, auth: undefined, cookie: undefined },
  ])
  clearVideoDownload(file)
  clearVideoDownload(file)
  assert.deepEqual(await readdir(dir), [])
})

test('清空内存后用一个字节找回强校验标识，再按已保存的偏移量续传', async (t) => {
  const { calls, get } = await fixture(t, 'resume')
  await assert.rejects(get())
  const fresh = await import(new URL('./video-output.ts?reload', import.meta.url).href)
  assert.equal(await get(fresh.downloadVideo), asData(original))
  assert.deepEqual(
    calls.map((c) => [c.range, c.etag]),
    [
      [undefined, undefined],
      ['bytes=0-0', undefined],
      [range, tag],
    ],
  )
})

for (const scenario of [
  'ignore',
  'bad-start',
  'new-tag',
  'reject',
  'weak',
  'damaged',
  'new-object',
] as const) {
  test('视频断点不可用时从头下载，禁止拼错文件 ' + scenario, async (t) => {
    const { file, calls, get } = await fixture(t, scenario)
    await assert.rejects(get())
    if (scenario === 'damaged') await writeFile(file + '.part', changed.subarray(0, offset))
    assert.equal(await get(), asData(changed))
    const ranges =
      scenario === 'ignore'
        ? [undefined, range]
        : scenario === 'weak' || scenario === 'damaged' || scenario === 'new-object'
          ? [undefined, undefined]
          : [undefined, range, undefined]
    assert.deepEqual(
      calls.map((c) => c.range),
      ranges,
    )
  })
}

test('开启续传仍拒绝超过 150 MiB 的视频', async (t) => {
  const { dir, get } = await fixture(t, 'oversize')
  await assert.rejects(get(), /超过大小限制/)
  assert.deepEqual(await readdir(dir), [])
})
