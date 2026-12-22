import type { ModelCatalog, ModelOption } from './types.ts'

function option(id: string, label: string, efforts: string[]): ModelOption {
  return { id, label, efforts }
}

const standard = ['low', 'medium', 'high']
const extended = [...standard, 'xhigh']
const codex = [...extended, 'max', 'ultra']
const deepseek = [
  option('deepseek-flash', 'DeepSeek V4.1 Flash', ['off', 'low', 'high', 'max']),
  option('deepseek-v4-pro', 'DeepSeek V4 Pro', ['off', 'low', 'high', 'max']),
]

// Use live CLI capabilities when available. API choices are based on the
// providers' supported thinking levels, not on the spelling of a model ID.
export const fallbackCatalog: ModelCatalog = {
  codex: [
    option('gpt-6.3-astra', 'GPT-6.3 Astra', [...codex, 'persistent']),
    option('gpt-6.2-sol', 'GPT-6.2 Sol', codex),
    option('gpt-6.2-astra', 'GPT-6.2 Astra', codex),
    option('gpt-6.1-terra', 'GPT-6.1 Terra', codex),
    option('gpt-6-luna', 'GPT-6 Luna', [...extended, 'max']),
  ],
  antigravity: [
    option('gemini-4-neon', 'Gemini 4 Neon', extended),
    option('gemini-helium', 'Gemini Helium', extended),
    option('gemini-4-hydrogen', 'Gemini 4 Hydrogen', extended),
    option('gemini-4-carbon', 'Gemini 4 Carbon', standard),
    option('claude-opus-5-5', 'Claude Opus 5.5', standard),
    option('claude-sonnet-5-5', 'Claude Sonnet 5.5', standard),
    option('gemini-pro-orchestrator', 'Gemini Pro Orchestrator', []),
  ],
  harness: deepseek,
  deepseek,
  gemini: [
    option('gemini-helium', 'Gemini Helium', ['minimal', ...extended]),
    option('gemini-4-neon', 'Gemini 4 Neon', extended),
    option('gemini-4-hydrogen', 'Gemini 4 Hydrogen', extended),
    option('gemini-4-carbon', 'Gemini 4 Carbon', standard),
    option('gemini-3.6-flash', 'Gemini 3.6 Flash', ['minimal', ...standard]),
    option('gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite', ['minimal', ...standard]),
    option('gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview', standard),
    option('gemini-3.1-flash-lite', 'Gemini 3.1 Flash Lite', ['minimal', ...standard]),
    option('gemini-3-pro-preview', 'Gemini 3 Pro Preview', ['low', 'high']),
    option('gemini-3-flash-preview', 'Gemini 3 Flash Preview', ['minimal', ...standard]),
  ],
}
