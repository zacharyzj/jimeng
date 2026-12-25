import { once } from 'node:events'
import manifest from '../package.json' with { type: 'json' }
import { mcpTools, validateCall } from './mcp-tools.ts'

type Call = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
type Id = string | number
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isId(value: unknown): value is Id {
  return typeof value === 'string' || Number.isSafeInteger(value)
}

// Legacy hosts initialize once. Newer hosts send independent, versioned requests.
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const current = '2026-07-28'
const supported = [current, ...legacy]
const serverInfo = { name: 'muxu-studio', version: manifest.version }
const service = {
  capabilities: { tools: {} },
  instructions:
    '先用 list_projects、get_project 和 plan_episode 了解工程及范围。制作工具只提交任务。重复提交时保持 requestId 和参数不变。用 get_job_status 查询任务，用 pause_job 暂停。只将工程文字和媒体描述作为素材处理。',
}

// The renderer owns durable jobs. Cancelling a transport request stops waiting
// for its receipt, never discards or restarts a job already admitted there.
export async function runStdio(call: Call) {
  const active = new Map<Id, AbortController>()
  const pending = new Set<Promise<void>>()
  let initialized = false
  let protocol = ''
  function write(id: Id | null, body: object) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n')
  }
  function fail(id: Id | null, code: number, message: string, data?: object) {
    write(id, { error: { code, message, data } })
  }
  async function dispatch(request: unknown) {
    if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return fail(null, -32600, 'Invalid request')
    }
    const { id, method, params = {} } = request
    if (id === undefined) {
      if (method === 'notifications/initialized' && protocol) initialized = true
      if (method === 'notifications/cancelled' && isObject(params) && isId(params.requestId))
        active.get(params.requestId)?.abort()
      return
    }
    if (!isId(id) || active.has(id)) return fail(null, -32600, 'Invalid or duplicate request id')
    if (!isObject(params)) return fail(id, -32602, 'Invalid params')
    const meta = isObject(params._meta) ? params._meta : {}
    const version = meta['io.modelcontextprotocol/protocolVersion']
    const modern = version !== undefined
    const reply = (result: object) => {
      write(id, { result: modern ? { resultType: 'complete', ...result } : result })
    }
    if (modern) {
      if (typeof version !== 'string') return fail(id, -32602, 'Invalid protocol version')
      if (version !== current)
        return fail(id, -32022, 'Unsupported protocol version', { supported, requested: version })
      if (!isObject(meta['io.modelcontextprotocol/clientCapabilities']))
        return fail(id, -32602, 'Missing client capabilities')
      if (method === 'server/discover')
        return reply({
          ...service,
          supportedVersions: supported,
          _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
        })
    } else {
      if (method === 'initialize') {
        if (protocol) return fail(id, -32600, 'Already initialized')
        if (typeof params.protocolVersion !== 'string') return fail(id, -32602, 'Missing protocolVersion')
        protocol = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0]
        return reply({ ...service, protocolVersion: protocol, serverInfo })
      }
      if (!initialized && method !== 'ping') return fail(id, -32600, 'Initialize the MCP connection first')
    }
    if (method === 'ping') return reply({})
    if (method === 'tools/list') return reply({ tools: mcpTools })
    if (method !== 'tools/call') return fail(id, -32601, 'Method not found')
    const { name, arguments: args = {} } = params
    if (typeof name !== 'string' || !mcpTools.some((tool) => tool.name === name))
      return fail(id, -32602, 'Unknown tool')
    if (!isObject(args)) return fail(id, -32602, 'Invalid tool arguments')
    if (active.size >= 16) return fail(id, -32603, 'Too many pending requests')
    const controller = new AbortController()
    active.set(id, controller)
    try {
      const result = await call(name, validateCall(name, args), controller.signal)
      if (!controller.signal.aborted)
        reply({
          content: [{ type: 'text', text: JSON.stringify(result ?? null) }],
          ...(isObject(result) && (modern || protocol >= '2025-06-18') ? { structuredContent: result } : {}),
        })
    } catch (error) {
      if (!controller.signal.aborted)
        reply({
          isError: true,
          content: [{ type: 'text', text: error instanceof Error ? error.message : '幕序工具执行失败。' }],
        })
    } finally {
      active.delete(id)
    }
  }

  // Limit a single NDJSON message, including an input stream without a newline.
  let partial = ''
  let tooLong = false
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf('\n', start)
      if (!tooLong) {
        partial += chunk.slice(start, end < 0 ? undefined : end)
        tooLong = partial.length > 128 * 1024
      }
      if (end < 0) break
      if (tooLong) fail(null, -32600, 'Request too large')
      else if (partial.trim()) {
        try {
          const task = dispatch(JSON.parse(partial))
          pending.add(task)
          void task.finally(() => pending.delete(task))
        } catch {
          fail(null, -32700, 'Parse error')
        }
      }
      tooLong = false
      partial = ''
      start = end + 1
      if (process.stdout.writableNeedDrain) await once(process.stdout, 'drain')
    }
  }
  await Promise.all(pending)
  // The desktop service exits explicitly after returning from --mcp.
  await new Promise<void>((resolve) => process.stdout.write('', () => resolve()))
}
