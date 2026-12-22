import { fallbackCatalog } from '../src/modelCatalog.ts'
import type { AgentOptions, ModelCatalog, ModelOption } from '../src/types.ts'
import { findCLI } from './cli.ts'
import { cliCatalog } from './cli-catalog.ts'

type Service = keyof ModelCatalog

// Gemini CLI 0.74 has its own model registry. Only advertise LOW / HIGH for
// entries marked as supporting thinking in that registry.
const geminiCliModels: ModelOption[] = [
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', efforts: ['low', 'high'] },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', efforts: [] },
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', efforts: [] },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', efforts: [] },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', efforts: [] },
  { id: 'gemini-3-pro-preview', label: 'Gemini 3 Pro Preview', efforts: ['low', 'high'] },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview', efforts: [] },
]

export function transportCatalog(geminiCLI: boolean, base: ModelCatalog = fallbackCatalog): ModelCatalog {
  return geminiCLI ? { ...base, gemini: geminiCliModels } : base
}

export async function loadCatalog(geminiCLI: boolean, force = false): Promise<ModelCatalog> {
  const catalog = { ...fallbackCatalog }
  await Promise.all(
    (['codex', 'antigravity'] as const).map(async (provider) => {
      const command = findCLI(provider)
      const options = await cliCatalog(provider, command, force).catch((): ModelOption[] => [])
      if (options.length) catalog[provider] = options
    }),
  )
  return transportCatalog(geminiCLI, catalog)
}

// Validate each role's settings against the catalog sent to this studio. Do
// not mutate process-wide provider defaults or silently map unsupported levels.
export function checkedOptions(
  provider: Service,
  input: { model?: unknown; effort?: unknown },
  catalog: ModelCatalog = fallbackCatalog,
): AgentOptions {
  const id = input.model === undefined ? '' : input.model
  const effort = input.effort === undefined ? '' : input.effort
  if (typeof id !== 'string' || typeof effort !== 'string') throw Error('模型和思考强度格式不正确。')
  const known = catalog[provider].find((m) => m.id === id)
  if (id && !/^[a-zA-Z0-9][\w.:-]{0,127}$/.test(id)) throw Error('模型 ID 不正确。')
  if (id && provider === 'harness' && !known) throw Error('DeepSeek Harness 不支持此模型，请重新选择。')
  if (effort && (!known?.efforts.includes(effort) || !/^[a-z]{2,20}$/.test(effort))) {
    throw Error('所选模型不支持此思考强度，请重新选择。')
  }
  return { model: id || undefined, effort: effort || undefined }
}
