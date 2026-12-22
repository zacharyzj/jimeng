import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) throw Error('请在 Windows 桌面用户下运行。')
const root = await realpath(new URL('../', import.meta.url))
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (pkg.name !== 'jimeng-studio' || !/^[a-z]:[\\/]/i.test(root))
  throw Error('请选择本机磁盘上的幕序组件目录。')
const local = join(root, '.local')
if (
  !existsSync(join(local, 'python311', 'Scripts', 'python.exe')) &&
  !existsSync(join(local, 'ComfyUI_windows_portable', 'python_embeded', 'python.exe'))
) {
  throw Error('请先安装至少一个本机组件，再运行 npm run local:link。')
}
const target = join(process.env.LOCALAPPDATA, 'MuxuStudio')
await mkdir(target, { recursive: true })
const file = join(target, 'local-components.json')
const temp = file + '.' + randomUUID() + '.tmp'
await writeFile(temp, JSON.stringify({ format: 1, root }) + '\n', { flag: 'wx' })
await rename(temp, file)
console.log('已为当前 Windows 用户登记幕序组件目录。重启桌面版即可使用。')
