import childProcess from 'node:child_process'
import fs from 'node:fs'
import { join } from 'node:path'
import { componentRoot } from './component-root.ts'
import type { FaceMatchResult } from '../src/faceMatch.ts'
import type { FrameMetrics as FrameInspection } from '../src/firstFrameReview.ts'
import type { Mouth } from '../src/sound.ts'

type Position = '左' | '右' | '中'
type Score = { name: string; distances: number[] }
type Detection = { faces: Mouth[]; distances: number[][] }

// Keep directions tied to the named subject. Looking left or turning right does
// not establish where a speaker is standing. Also handle "林夏穿白衬衫坐在画左".
function marks(description: string, cast: string[]) {
  const positions = new Map<string, Set<Position>>()
  const record = (name: string, direction: string) => {
    const side = /左|left/i.test(direction) ? '左' : /右|right/i.test(direction) ? '右' : '中'
    if (!positions.has(name)) positions.set(name, new Set())
    positions.get(name)!.add(side)
  }
  const sorted = [...cast].sort((a, b) => b.length - a.length)
  if (!sorted.length) return positions
  const pattern = new RegExp(sorted.map((n) => n.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')).join('|'), 'g')
  for (const text of description.split(/[，、。；！？,;!?\n]/)) {
    const tokens = [...text.matchAll(pattern)]
    for (const [i, token] of tokens.entries()) {
      const name = token[0]
      const before = text.slice(0, token.index).trim()
      const after = text.slice(token.index + name.length, tokens[i + 1]?.index).trim()
      const prefix =
        before.match(/(?:^|画面?|镜头)([左右](?:边|侧|方)?|正?中(?:央|间)?)(?:的|是|站着|坐着|[：:])?\s*$/) ??
        before.match(/(?:^|screen\s+)(left|right|cent(?:er|re))\s*[:：]?\s*$/i)
      if (prefix) record(name, prefix[1])
      const placement =
        after.match(/^(?:[（(【]\s*)?(?:画面?|镜头)?([左右][边侧]|正?中[央间]|[左右中](?=\s*[）)】]))/) ??
        after.match(
          /^(?:穿|身着|身穿|一袭|戴|披|着|（|\()[^，。]{0,38}?(?:坐在|站在|位于|处于|立于|坐于|站于)(?:画面?|镜头)?([左右](?:边|侧|方)?|正?中(?:央|间)?)/,
        ) ??
        after.match(
          /^(?:站在|坐在|站|坐|立于|在|位于|处于|居|靠|偏|画面?|镜头)(?:画面?|镜头)?([左右](?:边|侧|方)?|正?中(?:央|间)?)/,
        ) ??
        after.match(
          /^(?:is\s+|sits?\s+|stands?\s+)?(?:on\s+|at\s+|in\s+|\(\s*)(?:the\s+)?(?:screen\s+)?(left|right|cent(?:er|re))\b/i,
        )
      if (placement && !/(?:站在|坐在|位于|站到|移到|走到|的|在)$/.test(before)) record(name, placement[1])
    }
  }
  return positions
}

function positionIndex(faces: Mouth[], position: Position) {
  const index = position === '左' ? 0 : position === '右' ? faces.length - 1 : Math.floor(faces.length / 2)
  const x = faces[index]?.x
  if (
    !x ||
    (position === '左'
      ? x > 0.46
      : position === '右'
        ? x < 0.54
        : faces.length % 2 !== 1 || Math.abs(x - 0.5) > 0.14)
  )
    return -1
  if (faces.some((f, i) => i !== index && Math.abs(f.x - x) < 0.14)) return -1
  return index
}

// Require a clear winner both among people in the shot and among their looks.
// A single wardrobe reference in a crowd is not enough evidence.
function byAppearance(scores: Score[], name: string) {
  const usable = scores.filter((row) => row.distances.length)
  const values = usable.find((row) => row.name === name)?.distances
  if (!values || usable.length < 2) return -1
  const best = Math.min(...values)
  const face = values.indexOf(best)
  const next = Math.min(
    ...values.filter((_, i) => i !== face),
    ...usable.filter((row) => row.name !== name).map((row) => row.distances[face]),
  )
  return best <= 0.34 && next - best >= 0.085 && best < next * 0.75 ? face : -1
}

export function assignFaces(
  faces: Mouth[],
  names: string[],
  cast: string[],
  description: string,
  scores: Score[] = [],
): FaceMatchResult {
  const people = [...new Set([...cast, ...names])]
  const positions = marks(description, people)
  const candidates: FaceMatchResult['matches'] = []
  for (const name of people) {
    const found = positions.get(name)
    if (found && found.size > 1) continue
    const side = found?.values().next().value
    const look = byAppearance(scores, name)
    if (side) {
      const face = positionIndex(faces, side)
      if (face >= 0 && (look < 0 || look === face))
        candidates.push({ name, face, reason: '分镜明确标注画' + side + (look === face ? '，造型吻合' : '') })
    } else if (look >= 0) {
      candidates.push({ name, face: look, reason: '角色造型图的发色、服饰与画面吻合' })
    } else if (faces.length === 1 && people.length === 1 && cast.includes(name)) {
      candidates.push({ name, face: 0, reason: '分镜单人出镜' })
    }
  }
  // Even silent characters can invalidate an otherwise plausible match.
  return {
    faces,
    matches: candidates.filter(
      (item) =>
        names.includes(item.name) && candidates.filter((other) => other.face === item.face).length === 1,
    ),
  }
}

function labels(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    !value.every((name) => typeof name === 'string' && name.length <= 100)
  )
    throw Error('角色列表不正确。')
  return [...new Set(value.map((name: string) => name.trim()).filter(Boolean))]
}

function jpeg(value: unknown) {
  const prefix = 'data:image/jpeg;base64,'
  if (
    typeof value !== 'string' ||
    value.length > 3_000_000 ||
    !value.startsWith(prefix + '/9j/') ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(prefix.length))
  )
    throw Error('请使用本机提取的 JPEG 首帧和角色图。')
  return value.slice(prefix.length)
}

function localPath(...paths: string[]) {
  const file = join(componentRoot, ...paths)
  try {
    if (componentRoot && fs.realpathSync(file) === file) return file
  } catch {}
}

function detectorCommand() {
  const worker = localPath('scripts', 'face_match.py')
  const model = 'face_detection_yunet_2023mar.onnx'
  const muse = localPath('.local', 'musetalk', 'venv', 'Scripts', 'python.exe')
  if (worker && muse && localPath('.local', 'musetalk', 'models', model))
    return { python: muse, args: ['-I', '-B', worker] }
  // The portable install can supply the same CPU detector without running
  // KEEP or installing MuseTalk. Never retry a failed detection on another runtime.
  const portable = localPath('.local', 'ComfyUI_windows_portable', 'python_embeded', 'python.exe')
  if (
    worker &&
    portable &&
    localPath('scripts', 'keep_setup.py') &&
    localPath('.local', 'keep', 'site', 'cv2.pyd') &&
    localPath('.local', 'keep', 'models', model)
  )
    return { python: portable, args: ['-s', '-B', worker, '--keep-detector'] }
  throw Error('未找到本地人脸检测组件。请更新组件脚本并运行 npm run local:sync 或 npm run local:keep。')
}

export function frameInspectorReady(): boolean {
  try {
    detectorCommand()
    return true
  } catch {
    return false
  }
}

function inspection(result: FrameInspection): FrameInspection {
  const { width, height, faces, similar } = result
  const valid = (n: number, max: number) => Number.isFinite(n) && n >= 0 && n <= max
  if (
    ![width, height].every((n) => Number.isInteger(n) && n >= 32 && n <= 1280) ||
    !Array.isArray(faces) ||
    faces.length > 12 ||
    !Array.isArray(similar) ||
    similar.length > (faces.length * (faces.length - 1)) / 2
  )
    throw Error('首帧检测结果格式错误。')
  return {
    width,
    height,
    faces: faces.map(({ x, y, w, h, confidence, yaw, pitch, roll, light, contrast }) => {
      if (
        ![x, y, w, h, confidence].every((n) => valid(n, 1)) ||
        w === 0 ||
        h === 0 ||
        ![yaw, pitch, roll].every((n) => valid(n, 180)) ||
        !valid(light, 255) ||
        !valid(contrast, 255)
      )
        throw Error('首帧人脸数据无效。')
      return { x, y, w, h, confidence, yaw, pitch, roll, light, contrast }
    }),
    similar: similar.map(({ a, b, score }) => {
      if (
        !Number.isInteger(a) ||
        !Number.isInteger(b) ||
        a < 0 ||
        b <= a ||
        b >= faces.length ||
        !valid(score, 1)
      )
        throw Error('首帧相似度数据无效。')
      return { a, b, score }
    }),
  }
}

function detect(frame: string, references: string[], signal: AbortSignal): Promise<Detection>
function detect(frame: string, references: null, signal: AbortSignal): Promise<FrameInspection>
function detect(frame: string, references: string[] | null, signal: AbortSignal) {
  signal.throwIfAborted()
  const { python, args } = detectorCommand()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  return new Promise<Detection | FrameInspection>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { CUDA_VISIBLE_DEVICES: '', OPENCV_OPENCL_RUNTIME: 'disabled' }
    for (const key of [
      'SystemRoot',
      'windir',
      'USERPROFILE',
      'LOCALAPPDATA',
      'TEMP',
      'TMP',
      'SystemDrive',
      'PROCESSOR_ARCHITECTURE',
    ])
      if (process.env[key]) env[key] = process.env[key]
    const child = childProcess.spawn(python, args, {
      cwd: componentRoot,
      windowsHide: true,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const cancel = () => {
      if (!child.pid || child.exitCode !== null) return
      if (process.platform !== 'win32') return child.kill()
      // Windows venv launches a second Python process. Stop this tree only.
      const task = childProcess.spawn(
        join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, stdio: 'ignore' },
      )
      task.once('error', () => child.kill())
    }
    deadline.addEventListener('abort', cancel, { once: true })
    let result = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text) => (result = (result + text).slice(-16_384)))
    child.stdin.on('error', () => {})
    child.once('error', () => reject(Error('无法启动本机人脸检测。')))
    child.once('close', (code) => {
      deadline.removeEventListener('abort', cancel)
      if (signal.aborted) return reject(signal.reason)
      if (deadline.aborted) return reject(Error('本机人脸检测超时，请手动定位。'))
      if (code === 0) {
        try {
          const parsed = JSON.parse(result)
          if (references === null) return resolve(inspection(parsed))
          if (
            Array.isArray(parsed.faces) &&
            Array.isArray(parsed.distances) &&
            parsed.distances.length === references.length
          )
            return resolve(parsed)
        } catch {}
      }
      reject(Error('首帧检测失败，请检查本地人脸检测组件或手动定位。'))
    })
    // Do not write frames to disk or send actor names to the Python process.
    child.stdin.end(
      JSON.stringify(references === null ? { frame, inspectFrame: true } : { frame, references }),
    )
  })
}

export async function matchFaces(
  data: Record<string, unknown>,
  signal: AbortSignal,
): Promise<FaceMatchResult | FrameInspection> {
  signal.throwIfAborted()
  const frame = jpeg(data.frame)
  if (data.inspectFrame === true) return detect(frame, null, signal)
  const names = labels(data.names)
  const cast = labels(data.cast)
  const description = data.description
  if (
    typeof description !== 'string' ||
    description.length > 16000 ||
    !Array.isArray(data.references) ||
    data.references.length > 8
  )
    throw Error('分镜或参考图参数不正确。')
  const used = new Set<string>()
  const refs = data.references.map((item) => {
    if (!item || !cast.includes(item.name) || used.has(item.name)) throw Error('角色参考图不正确。')
    used.add(item.name)
    return { name: item.name, image: jpeg(item.image) }
  })
  const result = await detect(
    frame,
    refs.map((item) => item.image),
    signal,
  )
  return assignFaces(
    result.faces,
    names,
    cast,
    description,
    refs.map(({ name }, i) => ({ name, distances: result.distances[i] })),
  )
}
