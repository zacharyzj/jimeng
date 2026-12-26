import type { Asset, Episode, Project, Shot, Style } from './types.ts'
import { readDataURL } from './importFiles.ts'
import { restoredMediaAgents } from './media.ts'
import { stampVoice, scriptChanged } from './shotTimeline.ts'
import { markLegacyPreviews } from './videoSource.ts'
import { ledgerAfterRename } from './automationPlan.ts'
import type { WorkflowLedger } from './automationTypes.ts'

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

type FrameKey = 'firstFrame' | 'keyFrame' | 'wanEndFrame'
type StoredShot = Omit<Shot, FrameKey> & Partial<Record<FrameKey, string | Blob>>
type EpisodeWith<S> = Omit<Episode, 'shots'> & { shots: S[] }
type Stored = Omit<Project, 'assets' | 'episodes'> & {
  assets: (Omit<Asset, 'image'> & { image?: Blob | string })[]
  episodes: EpisodeWith<StoredShot>[]
  videoDefaultsVersion?: number
  revision?: string
  workflowLedger?: WorkflowLedger
}
const ledgers = new Map<string, WorkflowLedger>()
export const workflowLedgerFor = (id: string) => ledgers.get(id)
// Retain the last committed references only while a job may need to resume.
const checkpoints = new Map<string, Project>()
function rememberCheckpoint(p: Project, ledger?: WorkflowLedger) {
  if (ledger?.jobs.some((j) => j.state !== 'completed' && j.base === p.updated)) checkpoints.set(p.id, p)
  else checkpoints.delete(p.id)
}
const images = new WeakMap<Asset, Blob>()
const frames = new WeakMap<Shot, Partial<Record<FrameKey, { url: string; blob: Blob }>>>()
const frameKeys = ['firstFrame', 'keyFrame', 'wanEndFrame'] as const
const seen = new Map<string, string>()

// Process a few large first frames at a time. Script history contains text-only snapshots.
async function mapShots<S, T>(episodes: EpisodeWith<S>[], convert: (s: S) => Promise<T>) {
  const result: EpisodeWith<T>[] = []
  for (const e of episodes) {
    const shots: T[] = []
    for (let i = 0; i < e.shots.length; i += 8)
      shots.push(...(await Promise.all(e.shots.slice(i, i + 8).map(convert))))
    result.push({ ...e, shots })
  }
  return result
}

async function restoreShot(stored: StoredShot): Promise<Shot> {
  const { firstFrame, keyFrame, wanEndFrame, ...rest } = stored
  const shot: Shot = rest
  if (
    shot.dubbing &&
    !shot.dubbing.source &&
    !scriptChanged(shot) &&
    !shot.voiceDirection &&
    !shot.intonation
  )
    shot.dubbing = stampVoice(shot, shot.dubbing)
  const cache: Partial<Record<FrameKey, { url: string; blob: Blob }>> = {}
  for (const name of frameKeys) {
    const value = stored[name]
    if (value instanceof Blob) {
      const url = await readDataURL(value)
      shot[name] = url
      cache[name] = { url, blob: value }
    } else if (value) shot[name] = value
  }
  if (firstFrame || keyFrame || wanEndFrame) frames.set(shot, cache)
  return shot
}

async function storeShot(shot: Shot): Promise<StoredShot> {
  if (!shot.firstFrame && !shot.keyFrame && !shot.wanEndFrame) return shot
  const stored: StoredShot = { ...shot }
  const cache = frames.get(shot) ?? {}
  for (const name of frameKeys) {
    const url = shot[name]
    if (!url?.startsWith('data:image/')) continue
    let frame = cache[name]
    if (frame?.url !== url) {
      frame = { url, blob: await (await fetch(url)).blob() }
      cache[name] = frame
    }
    stored[name] = frame.blob
  }
  frames.set(shot, cache)
  return stored
}

export async function loadLocal(): Promise<[Project[], Style[]]> {
  const [projects, styles]: [Stored[], Style[]] = await Promise.all([
    transaction('projects', 'readonly', (s) => s.getAll()),
    transaction('styles', 'readonly', (s) => s.getAll()),
  ])
  const loaded = await Promise.all(
    projects.map(async ({ revision, assets, episodes, videoDefaultsVersion, workflowLedger, ...project }) => {
      if (workflowLedger) ledgers.set(project.id, workflowLedger)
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
      return {
        ...project,
        mediaAgents: restoredMediaAgents(project, videoDefaultsVersion),
        assets: restored,
        episodes: await mapShots(episodes, restoreShot),
      }
    }),
  )
  await markLegacyPreviews(loaded.filter((_, i) => !projects[i].videoDefaultsVersion))
  for (const p of loaded) rememberCheckpoint(p, ledgers.get(p.id))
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
      if (project) {
        seen.set(id, project.revision!)
        if (project.workflowLedger) ledgers.set(id, project.workflowLedger)
      } else {
        seen.delete(id)
        ledgers.delete(id)
        checkpoints.delete(id)
      }
      resolve()
    }
  })
}

export async function saveProject(p: Project, ledger?: WorkflowLedger) {
  if (!ledger) {
    const existing = ledgers.get(p.id)
    const previous = checkpoints.get(p.id)
    ledger = existing && previous ? ledgerAfterRename(previous, p, existing) : existing
  }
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
  const episodes = await mapShots(p.episodes, storeShot)
  await write(p.id, {
    ...p,
    assets,
    episodes,
    ...(ledger ? { workflowLedger: ledger } : {}),
    videoDefaultsVersion: 2,
    revision: crypto.randomUUID(),
  })
  rememberCheckpoint(p, ledger)
}
export const removeProject = (id: string) => write(id)
export const saveStyle = (style: Style) => transaction('styles', 'readwrite', (s) => s.put(style))
export const removeStyle = (name: string) => transaction('styles', 'readwrite', (s) => s.delete(name))
