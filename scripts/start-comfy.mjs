import { once } from 'node:events'
import { parseArgs } from 'node:util'
import { launchComfy } from '../server/comfy-service.ts'
const { values } = parseArgs({
  options: { s2v: { type: 'boolean' }, port: { type: 'string', default: '8188' } },
})
const child = launchComfy(false, Number(values.port), values.s2v)
const [code] = await once(child, 'close')
process.exitCode = code ?? 1
