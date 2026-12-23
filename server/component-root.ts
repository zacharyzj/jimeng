import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isSea } from 'node:sea'
import { fileURLToPath } from 'node:url'

// Never run an interpreter found via the current directory, a downloaded
// executable's neighbours, or a path supplied by a browser request.
export function registeredRoot(home?: string) {
  if (!home || !/^[a-z]:[\\/]/i.test(home)) return ''
  try {
    const registration = JSON.parse(readFileSync(join(home, 'local-components.json'), 'utf8'))
    const root = registration.root
    if (
      registration.format !== 1 ||
      typeof root !== 'string' ||
      !/^[a-z]:[\\/]/i.test(root) ||
      resolve(root) !== root ||
      realpathSync(root) !== root
    )
      return ''
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    if (
      pkg.name !== 'jimeng-studio' ||
      !existsSync(join(root, 'scripts', 'link-local.mjs')) ||
      !existsSync(join(root, '.local'))
    )
      return ''
    return root
  } catch {
    return ''
  }
}

export const studioHome = process.env.MUXU_STUDIO_HOME
export const componentRoot = isSea()
  ? registeredRoot(studioHome)
  : fileURLToPath(new URL('../', import.meta.url))
delete process.env.MUXU_STUDIO_HOME
