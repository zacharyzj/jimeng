import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { emptyEpisode, makeProject } from '../src/project.ts'
import type { Project, Shot } from '../src/types.ts'

// Supply only the IndexedDB and FileReader operations used by loadLocal and saveProject.
function globals(t: TestContext, values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
}

test('旧首帧字符串和新 Blob 双向兼容，重存未改动镜头不再转换，剧本历史不携带首帧', async (t) => {
  const p = makeProject({
    title: '月台',
    prompt: '',
    audience: '',
    ratio: '9:16',
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    style: { name: '测试', prompt: '', image: '' },
    episodes: [{ ...emptyEpisode(), body: '重逢' }],
  })
  const url = (i: number) => 'data:image/png;base64,' + btoa(String(i))
  p.episodes[0].shots = Array.from({ length: 101 }, (_, i): Shot => ({
    id: String(i),
    scene: '月台',
    characters: [],
    description: '',
    dialogue: '',
    camera: '',
    seconds: 3,
    firstFrame: url(i),
    autoFrameKey: 'key-' + i,
  }))
  type Row = Omit<Project, 'episodes'> & {
    episodes: { shots: { firstFrame?: Blob | string }[] }[]
    revision?: string
  }
  let row: Row = structuredClone(p)
  const db = {
    transaction(name: string) {
      const transaction = {
        oncomplete: () => {},
        objectStore: () => ({
          getAll() {
            queueMicrotask(() => transaction.oncomplete())
            return { result: name === 'projects' ? [structuredClone(row)] : [] }
          },
          get() {
            const request = { result: row, onsuccess: () => {} }
            queueMicrotask(() => request.onsuccess())
            return request
          },
          put(next: Row) {
            row = structuredClone(next)
            queueMicrotask(() => transaction.oncomplete())
          },
        }),
      }
      return transaction
    },
  }
  const indexedDB = {
    open() {
      const request = { result: db, onsuccess: () => {} }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  }
  class FileReader {
    result = ''
    onload = () => {}
    async readAsDataURL(blob: Blob) {
      this.result =
        'data:' + blob.type + ';base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  globals(t, { indexedDB, FileReader })
  const calls = t.mock.method(globalThis, 'fetch', async (data: string) => {
    assert.match(data, /^data:image\/png;base64,/)
    return new Response(Buffer.from(data.split(',')[1], 'base64'), {
      headers: { 'Content-Type': 'image/png' },
    })
  })
  const { loadLocal, saveProject } = await import('../src/store.ts')
  const [[loaded]] = await loadLocal()
  assert.equal(loaded.mediaAgents?.video.provider, 'comfyui')
  assert.equal(loaded.episodes[0].shots[100].firstFrame, url(100))
  loaded.mediaAgents!.video = { provider: 'demo' }
  await saveProject(loaded)
  assert.equal(calls.mock.callCount(), 101)
  assert.ok(row.episodes[0].shots.every((shot) => shot.firstFrame instanceof Blob))
  assert.deepEqual(row.versions[0].episodes[0].shots, [])
  await saveProject(loaded)
  const [[restored]] = await loadLocal()
  assert.equal(restored.mediaAgents?.video.provider, 'demo')
  assert.deepEqual(restored.episodes[0].shots, p.episodes[0].shots)
  await saveProject(restored)
  assert.equal(calls.mock.callCount(), 101)
  restored.episodes[0].shots[0] = { ...restored.episodes[0].shots[0], firstFrame: url(999) }
  await saveProject(restored)
  assert.equal(calls.mock.callCount(), 102)
  assert.equal(await (row.episodes[0].shots[0].firstFrame as Blob).text(), '999')
})
