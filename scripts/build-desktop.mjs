import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Data } from 'resedit'

const windows = process.env.SystemRoot || 'C:\\Windows'
const compiler = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
const sdkVersion = '1.0.3912.50'
const sdkHash = '8dd696301d8e5ad8389f26b636329bbf35754b793974e82168b1f6dda234eb07'
const sdkUrl = `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${sdkVersion}/microsoft.web.webview2.${sdkVersion}.nupkg`
const managed = ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll']
const loader = 'WebView2Loader.dll'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

export async function prepareWebView(root, stage) {
  if (!existsSync(compiler)) throw Error('找不到 .NET Framework 4.x 的 64 位 C# 编译器。')
  const cache = join(root, '.local', 'webview2')
  const pkg = join(cache, sdkVersion + '.nupkg')
  const cached = existsSync(pkg)
  const archive = cached ? pkg : join(stage, 'webview2.nupkg')
  if (!cached) {
    console.log(`从 NuGet 下载 Microsoft.Web.WebView2 ${sdkVersion} …`)
    execFileSync(
      join(windows, 'System32', 'curl.exe'),
      ['-q', '-fsSL', '--proto', '=https', '--retry', '2', '--max-time', '120', '-o', archive, sdkUrl],
      { stdio: 'inherit', windowsHide: true },
    )
  }
  if (sha256(await readFile(archive)) !== sdkHash)
    throw Error(`WebView2 SDK 校验失败，请检查下载或清理缓存 ${pkg}。`)
  if (!cached) {
    await mkdir(cache, { recursive: true })
    await rename(archive, pkg)
  }
  // Extract only the selected Windows x64 runtime files, never the NuGet build targets.
  const extract = (path) =>
    execFileSync(join(windows, 'System32', 'tar.exe'), ['-xOf', pkg, path], { windowsHide: true })
  for (const file of managed) await writeFile(join(stage, file), extract('lib/net462/' + file))
  await writeFile(join(stage, loader), extract('runtimes/win-x64/native/' + loader))
  return [`Microsoft.Web.WebView2 ${sdkVersion}`, extract('LICENSE.txt'), extract('NOTICE.txt')].join('\n\n')
}

export async function buildDesktop({ root, stage, version, candidate, icons, service }) {
  const desktop = join(root, 'desktop')
  const sources = (await readdir(desktop)).filter((file) => file.endsWith('.cs')).sort()
  const icon = new Data.IconFile()
  icon.icons = icons.map((data) => ({ data }))
  await writeFile(join(stage, 'app.ico'), Buffer.from(icon.generate()))

  const files = [basename(service), ...managed, loader]
  const entries = []
  for (const file of files) {
    const digest = sha256(await readFile(join(stage, file)))
    entries.push(`        { "${file}", "${digest}" },`)
  }
  // Embedded names and hashes come from the exact files handed to csc.
  await writeFile(
    join(stage, 'Bundle.cs'),
    `using System.Collections.Generic;
using System.Reflection;
[assembly: AssemblyTitle("幕序 · 短剧工作室")]
[assembly: AssemblyProduct("幕序 · 短剧工作室")]
[assembly: AssemblyCompany("幕序")]
[assembly: AssemblyVersion("${version}.0")]
[assembly: AssemblyFileVersion("${version}.0")]
[assembly: AssemblyInformationalVersion("${version}")]
static class Bundle
{
    public const string Version = "${version}";
    public static readonly Dictionary<string, string> Files = new Dictionary<string, string>
    {
${entries.join('\n')}
    };
}
`,
  )
  execFileSync(
    compiler,
    [
      '/nologo',
      '/target:winexe',
      '/platform:x64',
      '/optimize+',
      '/utf8output',
      '/codepage:65001',
      '/out:' + basename(candidate),
      '/win32manifest:' + join(desktop, 'app.manifest'),
      '/win32icon:app.ico',
      ...managed.map((file) => '/r:' + file),
      ...files.map((file) => '/resource:' + file + ',' + file),
      'Bundle.cs',
      ...sources.map((file) => join(desktop, file)),
    ],
    { cwd: stage, stdio: 'inherit', windowsHide: true },
  )
}
