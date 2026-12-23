import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas'
import { inspectVideo } from '../src/videoQuality.ts'
import type { Shot } from '../src/types.ts'

const shot: Shot = {
  id: 'shot',
  camera: '固定',
  scene: '路口',
  description: '挥手',
  characters: ['林冬'],
  seconds: 4,
  dialogue: '',
}
const blob = new Blob(['synthetic'], { type: 'video/mp4' })
const signal = new AbortController().signal

function install(t: TestContext, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  })
}

// Only the decoder is simulated. The frame sampling, comparison and JPEG encoder use real pixels.
function clip(
  t: TestContext,
  draw: (ctx: SKRSContext2D, index: number) => void,
  options: {
    width?: number
    height?: number
    duration?: number
    failAt?: number
    stalled?: boolean
  } = {},
) {
  const { width = 480, height = 480, duration = 4 } = options
  const player = createCanvas(width, height)
  const events = new EventTarget()
  const times: number[] = []
  let unloaded = false,
    attached = false,
    url = ''
  Object.assign(player, {
    videoWidth: width,
    videoHeight: height,
    duration,
    readyState: 2,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    removeAttribute(name: string) {
      if (name === 'src') attached = false
    },
    load() {
      unloaded = true
    },
  })
  Object.defineProperties(player, {
    src: {
      set(value: string) {
        attached = true
        url = value
        if (!options.stalled) queueMicrotask(() => events.dispatchEvent(new Event('loadedmetadata')))
      },
    },
    currentTime: {
      set(time: number) {
        const i = times.length
        times.push(time)
        draw(player.getContext('2d'), i)
        queueMicrotask(() => events.dispatchEvent(new Event(options.failAt === i ? 'error' : 'seeked')))
      },
    },
  })
  install(t, 'document', {
    createElement: (kind: string) => (kind === 'video' ? player : createCanvas(1, 1)),
  })
  const revoked = t.mock.method(URL, 'revokeObjectURL')
  return {
    times,
    released() {
      assert.ok(unloaded && !attached)
      assert.deepEqual(
        revoked.mock.calls.map((call) => call.arguments[0]),
        [url],
      )
    },
  }
}

function solid(ctx: SKRSContext2D, value: number) {
  ctx.fillStyle = 'rgb(' + [value, value, value] + ')'
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
}

test('无 DOM、空文件可降级，已取消时不启动解码', async () => {
  const result = await inspectVideo(blob, shot, signal)
  assert.equal(result.report.samples, 0)
  assert.match(result.report.warnings.join(''), /无法解码/)
  assert.equal(result.sheet, undefined)
  assert.match((await inspectVideo(new Blob(), shot, signal)).report.warnings.join(''), /为空/)
  await assert.rejects(inspectVideo(blob, shot, AbortSignal.abort()), { name: 'AbortError' })
})

test('竖屏 12 帧按时间排入联图，无人脸检测能力时保留检查范围说明', async (t) => {
  const source = clip(t, (ctx, i) => solid(ctx, 55 + i * 10), { width: 360, height: 720 })
  const { report, sheet } = await inspectVideo(blob, shot, signal)
  assert.deepEqual([report.width, report.height, report.duration, report.samples], [360, 720, 4, 12])
  assert.deepEqual(report.warnings, [])
  assert.equal(report.faceSamples, 0)
  assert.match(report.limitation!, /无法确认.*面部.*腿脚/)
  assert.match(sheet!, /^data:image\/jpeg;base64,/)
  const image = await loadImage(sheet!)
  assert.deepEqual([image.width, image.height], [960, 1500])
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  assert.ok(ctx.getImageData(50, 40, 1, 1).data[0] < ctx.getImageData(770, 1040, 1, 1).data[0])
  assert.ok(source.times[0] < 0.1 && source.times.at(-1)! > 3.9)
  assert.ok(source.times.every((time, i) => !i || time > source.times[i - 1]))
  source.released()
})

test('低分辨率、时长不符和全黑有提示，全黑不会重复诊断卡帧', async (t) => {
  clip(t, (ctx) => solid(ctx, 1), { duration: 2, width: 320, height: 180 })
  const { report } = await inspectVideo(blob, shot, signal)
  const notes = report.warnings.join('')
  assert.match(notes, /360/)
  assert.match(notes, /时长/)
  assert.match(notes, /黑屏/)
  assert.doesNotMatch(notes, /停滞|突变/)
})

for (const sustained of [true, false]) {
  test('极亮区域持续增加时提醒检查肤色，忽略单帧闪光 ' + sustained, async (t) => {
    clip(t, (ctx, i) => {
      solid(ctx, 50 + i * 4)
      if (i === 7 || (sustained && i > 7)) {
        ctx.fillStyle = 'white'
        ctx.fillRect(30, 30, 60, 60)
      }
    })
    const { report } = await inspectVideo(blob, shot, signal)
    assert.equal(
      report.warnings.some((w) => w.includes('高光、肤色')),
      sustained,
    )
  })
}

test('长时间定格和明显亮度跳变给出时间范围', async (t) => {
  clip(t, (ctx, i) => solid(ctx, i === 0 ? 0 : i < 6 ? 60 : 230))
  const { report } = await inspectVideo(blob, shot, signal)
  assert.match(report.warnings.join(''), /黑屏/)
  assert.match(report.warnings.join(''), /秒.*停滞/)
  assert.match(report.warnings.join(''), /秒附近画面突变/)
})

for (const walking of [false, true]) {
  test('相同平移样例只在有行走要求时提醒复核脚步 ' + String(walking), async (t) => {
    const texture = createCanvas(640, 480)
    const draw = texture.getContext('2d')
    for (let y = 0; y < 80; y++)
      for (let x = 0; x < 106; x++) {
        draw.fillStyle = 'hsl(' + ((x * 71 + y * x * 17) % 360) + ',90%,45%)'
        draw.fillRect(x * 6, y * 6, 6, 6)
      }
    clip(t, (ctx, i) => ctx.drawImage(texture, -i * 12, 0))
    const { report } = await inspectVideo(
      blob,
      { ...shot, description: '人向前走', videoPrompt: walking ? '向前走三步' : '走廊中镜头逐步横移' },
      signal,
    )
    assert.equal(
      report.warnings.some((w) => /疑似整体平移.*脚步/.test(w)),
      walking,
    )
  })
}

test('单人脸比较仅提示细节降低和检测框变化，多人画面不猜测身份', async (t) => {
  let index = 0
  clip(t, (ctx, i) => {
    index = i
    solid(ctx, 100 + i * 3)
    if (i === 4) return
    ctx.fillStyle = 'white'
    for (let x = 180; x < 300; x += 6) ctx.fillRect(x, 180, 3, 120)
  })
  install(
    t,
    'FaceDetector',
    class {
      async detect() {
        const face = { boundingBox: { x: 180, y: 180, width: 120, height: index === 8 ? 70 : 120 } }
        return index === 11 ? [face, face] : [face]
      }
    },
  )
  const { report } = await inspectVideo(blob, shot, signal)
  assert.equal(report.faceSamples, 11)
  assert.match(report.warnings.join(''), /细节锐减/)
  assert.match(report.warnings.join(''), /检测框比例突变.*可能是转头/)
})

test('中途解码出错报告抽样进度，不返回残缺联图并释放视频', async (t) => {
  const source = clip(t, (ctx) => solid(ctx, 120), { failAt: 3 })
  const { report, sheet } = await inspectVideo(blob, shot, signal)
  assert.equal(report.samples, 3)
  assert.match(report.warnings.join(''), /损坏.*编码/)
  assert.equal(sheet, undefined)
  source.released()
})

test('可选人脸检测器无响应时只等一次，照常完成其它检查', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const source = clip(t, (ctx, i) => solid(ctx, 100 + i * 4))
  let runs = 0
  install(
    t,
    'FaceDetector',
    class {
      detect() {
        runs++
        return new Promise(() => {})
      }
    },
  )
  const result = inspectVideo(blob, shot, signal)
  await new Promise<void>((resolve) => setImmediate(resolve))
  t.mock.timers.tick(300)
  const { report } = await result
  assert.equal(runs, 1)
  assert.equal(report.samples, 12)
  assert.equal(report.faceSamples, 0)
  assert.deepEqual(report.warnings, [])
  source.released()
})

test('取消等待中的解码会释放资源，且不会误报超时', async (t) => {
  const source = clip(t, () => {}, { stalled: true })
  const abort = new AbortController()
  const result = inspectVideo(blob, shot, abort.signal)
  abort.abort()
  await assert.rejects(result, { name: 'AbortError' })
  source.released()
})

test('无事件时在检查时限内返回，不阻断后续任务', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const source = clip(t, () => {}, { stalled: true })
  const result = inspectVideo(blob, shot, signal)
  t.mock.timers.tick(12_000)
  assert.match((await result).report.warnings.join(''), /超时/)
  source.released()
})
