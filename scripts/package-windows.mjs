import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { build } from 'esbuild'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import { buildDesktop, prepareWebView } from './build-desktop.mjs'
import { licenses } from './licenses.mjs'

const [major, minor] = process.versions.node.split('.').map(Number)
if (process.platform !== 'win32' || process.arch !== 'x64' || major < 25 || (major === 25 && minor < 5)) {
  throw Error('需要在 Windows 上用 x64 版 Node.js 25.5 或更新版本打包。')
}

const root = join(import.meta.dirname, '..')
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('请使用 x.y.z 格式的版本号。')
const name = `MuxuStudio-${version}-win-x64.exe`
const dist = join(root, 'dist')
const release = join(root, 'release')

async function appIcons() {
  const svg = await readFile(join(dist, 'mark.svg'), 'utf8')
  const logo = await loadImage(Buffer.from(svg.replace('<svg ', '<svg width="256" height="256" ')))
  return [16, 24, 32, 48, 64, 128, 256].map((size) => {
    const canvas = createCanvas(size, size)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#151618'
    ctx.roundRect(0, 0, size, size, size * 0.22)
    ctx.fill()
    ctx.drawImage(logo, size * 0.09, size * 0.09, size * 0.82, size * 0.82)
    return new Data.RawIconItem(canvas.toBuffer('image/png'), size, size, 32)
  })
}

// Only customize the new SEA output, never the installed Node runtime.
function brand(binary, icons) {
  // The runtime publisher's signature does not apply to our newly built application.
  const exe = NtExecutable.from(binary, { ignoreCert: true })
  const resources = NtExecutableResource.from(exe)
  const { entries } = resources
  for (const group of Resource.IconGroupEntry.fromEntries(entries)) {
    Resource.IconGroupEntry.replaceIconsForResource(entries, group.id, group.lang, icons)
  }
  const title = '幕序 · 本地模型服务'
  for (const vi of Resource.VersionInfo.fromEntries(entries)) {
    for (const lang of vi.getAllLanguagesForStringValues()) {
      vi.setFileVersion(version + '.0', lang.lang)
      vi.setProductVersion(version + '.0', lang.lang)
      vi.setStringValues(lang, {
        CompanyName: '幕序',
        ProductName: title,
        FileDescription: title,
        OriginalFilename: basename(service),
        InternalName: 'StudioService',
        ProductVersion: version,
        LegalCopyright: 'Includes Node.js. See licenses.txt.',
      })
    }
    vi.outputToResourceEntries(entries)
  }
  resources.outputResource(exe)
  return Buffer.from(exe.generate())
}

await mkdir(release, { recursive: true })
const stage = await mkdtemp(join(release, '.build-'))
const main = join(stage, 'server.mjs')
const notices = join(stage, 'licenses.txt')
const config = join(stage, 'sea.json')
const raw = join(stage, 'application.exe')
const service = join(stage, 'StudioService.exe')
const candidate = join(stage, name)
try {
  const webViewNotices = await prepareWebView(root, stage)
  await build({
    entryPoints: [join(root, 'server/index.ts')],
    outfile: main,
    platform: 'node',
    target: 'node25',
    format: 'esm',
    // Bundled CommonJS HTTP client imports Node built-ins in the ESM executable.
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
    bundle: true,
    external: ['vite'],
  })
  const assets = {}
  for (const item of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue
    const file = join(item.parentPath, item.name)
    assets[relative(dist, file).split(sep).join('/')] = file
  }
  await writeFile(notices, await licenses(webViewNotices))
  assets['licenses.txt'] = notices
  assets['director-review.md'] = join(root, 'skills', 'director-review', 'SKILL.md')
  assets['muxu-director.md'] = join(root, 'skills', 'muxu-director', 'SKILL.md')
  await writeFile(
    config,
    JSON.stringify({
      // Node records this name in the EXE. Keep the builder's home directory private.
      main: basename(main),
      mainFormat: 'module',
      output: raw,
      assets,
      disableExperimentalSEAWarning: true,
      execArgvExtension: 'none',
    }),
  )
  const options = { stdio: 'inherit', windowsHide: true }
  execFileSync(process.execPath, ['--build-sea', config], { ...options, cwd: stage })
  const icons = await appIcons()
  await writeFile(service, brand(await readFile(raw), icons))
  execFileSync(process.execPath, ['scripts/smoke-windows.mjs', service], { ...options, cwd: root })
  await buildDesktop({ root, stage, version, candidate, icons, service })
  // Verify the final binary before publishing over a previously working build.
  execFileSync(process.execPath, ['scripts/test-desktop.mjs', candidate], { ...options, cwd: root })
  const bytes = await readFile(candidate)
  const output = join(release, name)
  await rename(candidate, output)
  const digest = createHash('sha256').update(bytes).digest('hex')
  await writeFile(output + '.sha256', digest + '  ' + name + '\n')
  console.log(`已生成 ${output}  (${(bytes.length / 1024 / 1024).toFixed(1)} MiB)`)
} finally {
  for (const file of await readdir(stage)) await rm(join(stage, file), { force: true })
  await rmdir(stage)
}
