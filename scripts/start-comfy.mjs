import { once } from 'node:events'
import { launchComfy } from '../server/comfy-service.ts'
const child = launchComfy(false)
const [code] = await once(child, 'close')
process.exitCode = code ?? 1
