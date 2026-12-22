import { lstat, readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { run, type Command } from './cli-process.ts'
import { antigravityEfforts as agyLevels, antigravityProbeMs, antigravityStatus } from './antigravity.ts'
import type { ModelOption } from '../src/types.ts'

const codexLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const slug = /^[a-zA-Z0-9][\w.:-]{0,127}$/

function displayName(value: unknown, id: string) {
  return typeof value === 'string' && /^[\p{L}\p{N} ._:+()/-]{1,100}$/u.test(value) ? value.trim() || id : id
}

// Only project public metadata. The raw Codex catalog also includes long
// instructions, descriptions and options not intended for the studio UI.
function codexModels(raw: string) {
  const parsed = JSON.parse(raw)
  const rows = Array.isArray(parsed) ? parsed : parsed?.models
  const result = new Map<string, ModelOption>()
  if (!Array.isArray(rows)) return []
  for (const model of rows) {
    const id = model?.slug
    if (typeof id !== 'string' || !slug.test(id) || result.has(id)) continue
    if (model.visibility && model.visibility !== 'list') continue
    const levels = Array.isArray(model.supported_reasoning_levels) ? model.supported_reasoning_levels : []
    const efforts = codexLevels.filter((level) =>
      levels.some((l: { effort?: string } | null) => l?.effort === level),
    )
    result.set(id, { id, label: displayName(model.display_name, id), efforts })
  }
  return [...result.values()]
}

// 'agy models' lists one tab-separated ID and label per effort variant.
// Only collapse matching suffixes. E.g. Orchestrator (Neon) is a fixed
// selection, distinct from Orchestrator (Carbon), with no --effort flag.
function agyModels(raw: string) {
  const result = new Map<string, ModelOption>()
  for (const line of raw.split(/\r?\n/)) {
    const pair = line.trim().match(/^(\S+)(?:\t+| {2,})(.+)$/)
    if (!pair || !slug.test(pair[1]) || !pair[1].includes('-')) continue
    const suffix = pair[2].match(/\s+\(([a-z]+)\)$/i)
    const level = suffix?.[1].toLowerCase()
    const split = level && agyLevels.includes(level) && pair[1].endsWith('-' + level)
    const id = split ? pair[1].slice(0, -level.length - 1) : pair[1]
    const name = split ? pair[2].slice(0, suffix?.index) : pair[2]
    const item = result.get(id) ?? { id, label: displayName(name, id), efforts: [] }
    if (split && !item.efforts.includes(level)) item.efforts.push(level)
    result.set(id, item)
  }
  return [...result.values()].map(({ id, label, efforts }) => ({
    id,
    label,
    efforts: agyLevels.filter((level) => efforts.includes(level)),
  }))
}

async function cachedCodexModels() {
  const path = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'models_cache.json')
  const info = await lstat(path)
  if (!info.isFile() || info.size > 8_000_000) return []
  return codexModels(await readFile(path, 'utf8'))
}

type Name = 'codex' | 'antigravity'

async function discover(name: Name, command: Command): Promise<ModelOption[]> {
  const codex = name === 'codex'
  try {
    const started = Date.now()
    if (!codex && !(await antigravityStatus(command)).ready) return []
    const args = codex ? ['debug', 'models'] : ['models']
    const budget = codex ? 10_000 : antigravityProbeMs('models', Date.now() - started)
    const result = await run(command, args, '', tmpdir(), AbortSignal.timeout(budget))
    const options = codex ? codexModels(result) : agyModels(result)
    if (options.length) return options
  } catch {
    // Older CLIs may not support enumeration. Keep unrelated providers usable.
  }
  return codex ? cachedCodexModels().catch(() => []) : []
}

type CatalogEntry = { key: string; promise: Promise<ModelOption[]>; expires?: number }
const entries = new Map<Name, CatalogEntry>()

export function cliCatalog(name: Name, command: Command | undefined, force = false): Promise<ModelOption[]> {
  if (!command) {
    entries.delete(name)
    return Promise.resolve([])
  }
  const key = JSON.stringify([command, process.env.CODEX_HOME, homedir()])
  const existing = entries.get(name)
  if (existing?.key === key && (!existing.expires || (!force && existing.expires > Date.now()))) {
    return existing.promise
  }
  // Only hold one entry per provider. Cache successful discovery, not errors,
  // and let a manual refresh bypass the cache without starting duplicate work.
  const entry: CatalogEntry = { key, promise: discover(name, command) }
  entries.set(name, entry)
  entry.promise.then((options) => {
    if (options.length) entry.expires = Date.now() + 5 * 60_000
    else if (entries.get(name) === entry) entries.delete(name)
  })
  return entry.promise
}
