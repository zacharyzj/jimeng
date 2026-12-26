import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { workflowActions } from '../src/automationTypes.ts'
import { mcpTools, validateCall } from './mcp-tools.ts'

const job = { projectId: 'p-001', episode: 1, requestId: 'episode01:v1' }
test('every workflow action advertises and enforces its mandatory arguments', () => {
  const names = new Set(mcpTools.map((t) => t.name))
  assert.equal(names.size, mcpTools.length)
  assert.equal(names.size, 25)
  for (const action of workflowActions) {
    const schema = mcpTools.find((tool) => tool.name === action)!.inputSchema
    assert.equal(schema.additionalProperties, false)
    const args: Record<string, unknown> = { ...job }
    if (action === 'repair_shot') Object.assign(args, { shot: 1, overwrite: true })
    if (action === 'postprocess') args.effects = ['keep', 'upscale']
    assert.deepEqual(validateCall(action, args), args)
    assert.deepEqual([...schema.required].sort(), Object.keys(args).sort())
    for (const key of Object.keys(args)) {
      const missing = { ...args }
      delete missing[key]
      assert.throws(() => validateCall(action, missing))
    }
    assert.throws(() => validateCall(action, { ...args, apiKey: 'x' }))
  }
  const draft = {
    title: '雪夜',
    idea: '三只萌宠听到钥匙声',
    episodes: 1,
    episodeMinutes: 3,
    ratio: '9:16',
    requestId: 'pets-1',
  }
  assert.deepEqual(validateCall('create_project', draft), draft)
  assert.deepEqual(validateCall('create_project', { ...draft, episodeMinutes: 0.5 }).episodeMinutes, 0.5)
  assert.deepEqual(validateCall('create_project', { ...draft, episodeMinutes: 15.5 }).episodeMinutes, 15.5)
  assert.throws(() => validateCall('create_project', { ...draft, episodes: 31 }))
  assert.throws(() => validateCall('create_project', { ...draft, episodeMinutes: 0 }))
  assert.throws(() => validateCall('create_project', { ...draft, episodeMinutes: 0.4 }))
  assert.throws(() => validateCall('create_project', { ...draft, episodeMinutes: 30.5 }))
  assert.throws(() => validateCall('create_project', { ...draft, episodeMinutes: 3.15 }))
  assert.throws(() => validateCall('create_project', { ...draft, episodeMinutes: '3' }))
  assert.throws(() => validateCall('create_project', { ...draft, ratio: '1:3' }))
  assert.throws(() => validateCall('create_project', { ...draft, idea: ' ' }))
  assert.deepEqual(validateCall('get_studio_status', {}), {})
  assert.deepEqual(validateCall('start_local_service', { service: 'h3' }), { service: 'h3' })
  assert.throws(() => validateCall('start_local_service', { service: 'unknown' }))
  assert.deepEqual(validateCall('cancel_pending_video', { projectId: job.projectId, episode: 1, shot: 3 }), {
    projectId: job.projectId,
    episode: 1,
    shot: 3,
  })
  assert.throws(() => validateCall('update_project', { projectId: job.projectId }))
  assert.deepEqual(validateCall('update_project', { projectId: job.projectId, episodeMinutes: 2.5 }), {
    projectId: job.projectId,
    episodeMinutes: 2.5,
  })
  assert.throws(() => validateCall('update_shot', { projectId: job.projectId, episode: 1, shot: 1 }))
  assert.deepEqual(
    validateCall('update_shot', {
      projectId: job.projectId,
      episode: 1,
      shot: 1,
      dialogue: '',
      seconds: 4,
      tier: 'premium',
    }),
    { projectId: job.projectId, episode: 1, shot: 1, dialogue: '', seconds: 4, tier: 'premium' },
  )
  assert.throws(() => validateCall('update_shot', { projectId: job.projectId, episode: 1, shot: 1, seconds: 2 }))
  assert.throws(() =>
    validateCall('update_shot', { projectId: job.projectId, episode: 1, shot: 1, tier: 'ultra' }),
  )
})

test('reject invalid ranges, ambiguous scopes and capabilities outside the workflow', () => {
  assert.deepEqual(validateCall('list_projects', {}), {})
  assert.throws(() => validateCall('list_projects', JSON.parse('{"__proto__":{}}')))
  assert.throws(() => validateCall('list_projects', { toString: 42 }))
  assert.throws(() => validateCall('constructor', {}))
  assert.throws(() => validateCall('list_jobs', []))
  assert.throws(() => validateCall('get_project', { projectId: job.projectId, shot: 1 }))
  assert.throws(() => validateCall('pause_job', { jobId: '../job' }))
  for (const args of [
    { episode: 0 },
    { shot: 1.5 },
    { shot: '2' },
    { maxRetries: 2 },
    { maxRetries: -1 },
    { overwrite: true },
    { instruction: '\0' },
    { url: 'https://invalid' },
    { projectId: '' },
    { requestId: 123 },
  ]) {
    assert.throws(() => validateCall('generate_video', { ...job, ...args }))
  }
  assert.throws(() => validateCall('generate_script', { ...job, shot: 1 }))
  assert.throws(() => validateCall('repair_shot', { ...job, shot: 1, overwrite: false }))
  assert.throws(() => validateCall('auto_direct', { ...job, shot: 1, subtitles: true }))
  for (const effects of [[], ['keep', 'keep'], ['invalid'], [false], ['lipsync', {}], null]) {
    assert.throws(() => validateCall('postprocess', { ...job, effects }))
  }
  assert.doesNotThrow(() =>
    validateCall('auto_direct', { ...job, shot: 1, maxRetries: 1, effects: ['keep', 'lipsync'] }),
  )
})

test('only voice and auto-director jobs accept an explicit boolean for automatic casting', () => {
  for (const tool of ['generate_voice', 'auto_direct']) {
    assert.equal(validateCall(tool, job).autoCast, undefined)
    for (const autoCast of [true, false]) {
      assert.equal(validateCall(tool, { ...job, autoCast }).autoCast, autoCast)
    }
    assert.throws(() => validateCall(tool, { ...job, autoCast: 'true' }))
  }
  assert.throws(() => validateCall('generate_audio', { ...job, autoCast: true }))
})

// Exercise the wire protocol through a real child process without talking to the
// renderer, opening a project, or starting a generator.
const fixture = [
  "import { runStdio } from './server/mcp-stdio.ts'",
  'await runStdio(async (name, args, signal) => {',
  "  if (name === 'pause_job') throw Error('cannot pause')",
  "  if (name === 'list_jobs') await new Promise(resolve => signal.addEventListener('abort', resolve))",
  '  return {name, args}',
  '})',
].join('\n')
function exchange(...messages: unknown[]) {
  const input = messages.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join('\r\n') + '\r\n'
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', fixture], {
    cwd: new URL('../', import.meta.url),
    input,
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}
function rpc(id: number | string | undefined, method: string, params: object = {}) {
  return { jsonrpc: '2.0', id, method, params }
}
const hello = [
  rpc(0, 'initialize', {
    protocolVersion: '2025-11-25',
    clientInfo: { name: 'test', version: '1' },
    capabilities: {},
  }),
  rpc(undefined, 'notifications/initialized'),
]
test('legacy initialization, discovery, UTF-8 responses, transport cancellation and EOF', () => {
  const args = { ...job, instruction: '快切\n慢镜头 🎬' }
  const replies = exchange(
    rpc(-1, 'tools/list'),
    ...hello,
    rpc(1, 'tools/list'),
    rpc(2, 'tools/call', { name: 'list_jobs' }),
    rpc(undefined, 'notifications/cancelled', { requestId: 2 }),
    rpc(undefined, 'tools/call', { name: 'generate_video', arguments: args }),
    rpc(3, 'ping'),
    rpc('g', 'tools/call', { name: 'generate_video', arguments: args }),
  )
  assert.deepEqual(
    replies.map((r) => r.id),
    [-1, 0, 1, 3, 'g'],
  )
  assert.equal(replies[0].error.code, -32600)
  assert.equal(replies[1].result.protocolVersion, '2025-11-25')
  assert.deepEqual(replies[2].result.tools, mcpTools)
  assert.deepEqual(replies[3].result, {})
  const answer = { name: 'generate_video', args }
  assert.deepEqual(replies[4].result.structuredContent, answer)
  assert.deepEqual(JSON.parse(replies[4].result.content[0].text), answer)
})
test('modern calls carry per-request capabilities and do not require a handshake', () => {
  const key = 'io.modelcontextprotocol/protocolVersion'
  const _meta = { [key]: '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
  const [info, unsupported, missingCapabilities, missingVersion, call] = exchange(
    rpc(1, 'server/discover', { _meta }),
    rpc(2, 'tools/list', { _meta: { ..._meta, [key]: '2099-01-01' } }),
    rpc(3, 'tools/list', { _meta: { [key]: _meta[key] } }),
    rpc(4, 'tools/list'),
    rpc(5, 'tools/call', { name: 'list_projects', _meta }),
  )
  assert.equal(info.result.resultType, 'complete')
  assert.ok(info.result.supportedVersions.includes(_meta[key]))
  assert.equal(unsupported.error.code, -32022)
  assert.ok(unsupported.error.data.supported.includes(_meta[key]))
  assert.equal(missingCapabilities.error.code, -32602)
  assert.ok(missingVersion.error)
  assert.equal(call.result.resultType, 'complete')
  assert.equal(call.result.structuredContent.name, 'list_projects')
})
test('malformed lines and invalid arguments are isolated, application errors remain tool results', () => {
  const [bad, oversize, , unknown, invalid, service] = exchange(
    '{broken',
    'x'.repeat(131073),
    ...hello,
    rpc(1, 'tools/call', { name: 'run_shell' }),
    rpc(2, 'tools/call', { name: 'generate_video', arguments: { ...job, path: 'no' } }),
    rpc(3, 'tools/call', { name: 'pause_job', arguments: { jobId: 'j1' } }),
  )
  assert.equal(bad.error.code, -32700)
  assert.equal(oversize.error.code, -32600)
  assert.equal(unknown.error.code, -32602)
  assert.equal(invalid.result.isError, true)
  assert.equal(service.result.isError, true)
  assert.equal(service.result.content[0].text, 'cannot pause')
})
