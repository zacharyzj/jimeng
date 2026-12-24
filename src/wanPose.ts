import { encodeCanvas, frameSequence, targetSize } from './wanFrames.ts'
type Point = [number, number] | undefined
type Person = Point[]
type Frame = Person[]
const limbs = [
  [1, 2],
  [1, 5],
  [2, 3],
  [3, 4],
  [5, 6],
  [6, 7],
  [1, 8],
  [8, 9],
  [9, 10],
  [1, 11],
  [11, 12],
  [12, 13],
  [1, 0],
  [0, 14],
  [14, 16],
  [0, 15],
  [15, 17],
]
// OpenPose Body-25 places the mid-hip at index 8. COCO-18 does not.
const body25 = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]
export function poseFrames(input: unknown, hideEyeEars = false): Frame[] {
  const obj = input as { frames?: unknown; width?: number; height?: number; people?: unknown }
  const raw = Array.isArray(obj) ? obj : (obj?.frames ?? [obj])
  if (!Array.isArray(raw) || !raw.length || raw.length > 1200)
    throw Error('请选择含 1 到 1200 帧的 OpenPose JSON。')
  let visible = false
  const frames = raw.map((frame): Frame => {
    if (!Array.isArray(frame?.people) || frame.people.length > 8)
      throw Error('每帧需有 people 数组，至多 8 位角色。')
    const width = frame.canvas_width ?? frame.width ?? obj.width ?? 1
    const height = frame.canvas_height ?? frame.height ?? obj.height ?? 1
    if (![width, height].every((n) => Number.isFinite(n) && n >= 1 && n <= 32768))
      throw Error('骨骼画布尺寸无效。')
    return frame.people.map((person: { pose_keypoints_2d: unknown }) => {
      const a = person?.pose_keypoints_2d
      if (
        !Array.isArray(a) ||
        ![54, 75].includes(a.length) ||
        !a.every((v) => typeof v === 'number' && Number.isFinite(v))
      )
        throw Error('每人的 pose_keypoints_2d 应包含 18 或 25 组 x、y、置信度。')
      return Array.from({ length: 18 }, (_, i): Point => {
        if (hideEyeEars && i >= 14) return
        const j = (a.length === 75 ? body25[i] : i) * 3
        if (a[j + 2] < 0.2) return
        const x = a[j] / width,
          y = a[j + 1] / height
        if (x < 0 || x > 1 || y < 0 || y > 1) return
        visible = true
        return [x, y]
      })
    })
  })
  if (!visible || !frames.some((f) => f.some((p) => limbs.some(([a, b]) => p[a] && p[b]))))
    throw Error('没有可见骨骼。像素坐标需要标明 width 和 height。')
  return frames
}
export function poseAt(frames: Frame[], position: number) {
  const at = Math.max(0, Math.min(1, position)) * (frames.length - 1)
  const a = frames[Math.floor(at)],
    b = frames[Math.ceil(at)],
    t = at - Math.floor(at)
  if (!t || a.length !== b.length) return t < 0.5 ? a : b
  return a.map((person, i) =>
    person.map((p, j): Point => {
      const q = b[i][j]
      if (!p || !q) return t < 0.5 ? p : q
      return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]
    }),
  )
}
export async function skeletonSequence(
  input: unknown,
  ratio: string,
  seconds: number,
  signal: AbortSignal,
  hideEyeEars = false,
) {
  const frames = poseFrames(input, hideEyeEars)
  const canvas = document.createElement('canvas')
  const [w, h] = targetSize(ratio)
  canvas.width = w
  canvas.height = h
  const g = canvas.getContext('2d', { alpha: false })!
  const parts: Uint8Array[] = []
  for (let k = 0; k <= seconds * 16; k++) {
    signal.throwIfAborted()
    g.fillStyle = 'black'
    g.fillRect(0, 0, w, h)
    for (const person of poseAt(frames, k / (16 * seconds))) {
      for (const [i, [a, b]] of limbs.entries()) {
        const p = person[a],
          q = person[b]
        if (!p || !q) continue
        const dx = (q[0] - p[0]) * w,
          dy = (q[1] - p[1]) * h
        g.fillStyle = 'hsl(' + i * 20 + ' 100% 30%)'
        g.beginPath()
        g.ellipse(
          (w * (p[0] + q[0])) / 2,
          (h * (p[1] + q[1])) / 2,
          Math.hypot(dx, dy) / 2,
          3,
          Math.atan2(dy, dx),
          0,
          Math.PI * 2,
        )
        g.fill()
      }
      person.forEach((p, i) => {
        if (!p) return
        g.fillStyle = 'hsl(' + i * 20 + ' 100% 50%)'
        g.beginPath()
        g.arc(p[0] * w, p[1] * h, 3, 0, Math.PI * 2)
        g.fill()
      })
    }
    parts.push(await encodeCanvas(canvas))
  }
  return frameSequence(parts)
}
