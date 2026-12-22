import type { Asset, Project, Style } from './types.ts'
import { readDataURL } from './importFiles.ts'

const db = new Promise<IDBDatabase>((resolve, reject) => {
  const open = indexedDB.open('muxu-studio', 1)
  open.onupgradeneeded = () => {
    open.result.createObjectStore('projects', { keyPath: 'id' })
    open.result.createObjectStore('styles', { keyPath: 'name' })
  }
  open.onsuccess = () => resolve(open.result)
  open.onerror = () => reject(open.error)
})

async function transaction<T>(
  name: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const tx = (await db).transaction(name, mode)
  const request = fn(tx.objectStore(name))
  return new Promise<T>((resolve, reject) => {
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}

type Stored = Omit<Project, 'assets'> & {
  assets: (Omit<Asset, 'image'> & { image?: Blob | string })[]
  revision?: string
}
const images = new WeakMap<Asset, Blob>()
const seen = new Map<string, string>()

export async function loadLocal(): Promise<[Project[], Style[]]> {
  const [projects, styles]: [Stored[], Style[]] = await Promise.all([
    transaction('projects', 'readonly', (s) => s.getAll()),
    transaction('styles', 'readonly', (s) => s.getAll()),
  ])
  const loaded = await Promise.all(
    projects.map(async ({ revision, assets, ...project }) => {
      seen.set(project.id, revision || 'legacy')
      const restored = await Promise.all(
        assets.map(async (a) => {
          const { image, ...rest } = a
          if (!(image instanceof Blob)) return { ...rest, image }
          const asset = { ...rest, image: await readDataURL(image) }
          images.set(asset, image)
          return asset
        }),
      )
      return { ...project, assets: restored }
    }),
  )
  return [loaded, styles]
}

export class Conflict extends Error {}
// Check and replace in one transaction. A stale tab cannot overwrite another tab's render.
async function write(id: string, project?: Stored) {
  const tx = (await db).transaction('projects', 'readwrite')
  const store = tx.objectStore('projects')
  const previous = store.get(id)
  return new Promise<void>((resolve, reject) => {
    previous.onsuccess = () => {
      const old = previous.result as Stored | undefined
      if (seen.get(id) !== (old ? old.revision || 'legacy' : undefined)) {
        reject(new Conflict('其他窗口已更改或删除此项目。请将当前内容另存为副本。'))
        tx.abort()
        return
      }
      if (project) store.put(project)
      else store.delete(id)
    }
    tx.onabort = () => reject(tx.error)
    tx.oncomplete = () => {
      if (project) seen.set(id, project.revision!)
      else seen.delete(id)
      resolve()
    }
  })
}

export async function saveProject(p: Project) {
  // IndexedDB persists blobs outside the structured record, avoiding huge base64 copies.
  const assets = await Promise.all(
    p.assets.map(async (a) => {
      if (!a.image?.startsWith('data:image/')) return a
      let image = images.get(a)
      if (!image) {
        image = await (await fetch(a.image)).blob()
        images.set(a, image)
      }
      return { ...a, image }
    }),
  )
  return write(p.id, { ...p, assets, revision: crypto.randomUUID() })
}
export const removeProject = (id: string) => write(id)
export const saveStyle = (style: Style) => transaction('styles', 'readwrite', (s) => s.put(style))
export const removeStyle = (name: string) => transaction('styles', 'readwrite', (s) => s.delete(name))
