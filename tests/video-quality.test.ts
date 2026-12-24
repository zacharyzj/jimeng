import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas'
import { boundarySheet, faceTrackSheet, inspectVideo, lipCheckpoints } from '../src/videoQuality.ts'
import { reviewVideo } from '../src/videoReview.ts'
import { makeProject, presets } from '../src/project.ts'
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

const box = (x: number, w = 0.15) => ({ x, y: 0.48, w, h: w * 1.15, confidence: 0.92 })

test('面部联图沿用常规抽样时刻，面积排序反转也不交换左右人物，跟踪中断留空', async (t) => {
  const fake = clip(t, (ctx) => {
    ctx.fillStyle = 'red'
    ctx.fillRect(0, 0, 240, 480)
    ctx.fillStyle = 'blue'
    ctx.fillRect(240, 0, 240, 480)
  })
  const sent: { url: string; payload: Record<string, unknown> }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const i = sent.length
    sent.push({ url, payload: JSON.parse(String(init.body)) })
    const left = box(0.25 + i * 0.005, i % 2 ? 0.15 : 0.18)
    const right = box(0.75 - i * 0.005, i % 2 ? 0.18 : 0.15)
    const lowerEdge = { ...box(0.48, 0.31), y: 0.97 }
    const faces = i === 3 ? [right] : i % 2 ? [right, left, lowerEdge] : [lowerEdge, left, right]
    return Response.json({ value: { width: 480, height: 480, faces } })
  })
  const result = await faceTrackSheet({ ...shot, video: blob, characters: ['左', '右'] }, signal)
  fake.released()
  assert.deepEqual(
    fake.times.map((t) => t.toFixed(2)),
    ['0.05', '0.76', '1.47', '2.53', '3.24', '3.95'],
  )
  assert.equal(sent.length, 6)
  for (const { url, payload } of sent) {
    assert.equal(url, '/api/face-match')
    assert.deepEqual(Object.keys(payload).sort(), ['frame', 'inspectFrame'])
    assert.equal(payload.inspectFrame, true)
    assert.match(String(payload.frame), /^data:image\/jpeg;base64,/)
  }
  const image = await loadImage(result!)
  const ctx = createCanvas(image.width, image.height).getContext('2d')
  ctx.drawImage(image, 0, 0)
  for (let i = 0; i < 6; i++) {
    const x = Math.round((image.width * (i + 0.5)) / 6)
    const red = ctx.getImageData(x, 100, 1, 1).data
    const blue = ctx.getImageData(x, 100 + image.height / 2, 1, 1).data
    assert.ok(i < 3 ? red[0] > 230 && red[2] < 20 : red[0] < 20 && red[2] < 20)
    assert.ok(blue[2] > 230 && blue[0] < 20)
  }
})

test('相近的两个候选不强行跟踪，空镜不调用本机逐帧检测', async (t) => {
  const fake = clip(t, (ctx) => solid(ctx, 120))
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => {
    const faces = requests++ === 0 ? [box(0.5)] : [box(0.46), box(0.54)]
    return Response.json({ value: { width: 480, height: 480, faces } })
  })
  assert.equal(await faceTrackSheet({ ...shot, video: blob, characters: [] }, signal), undefined)
  assert.equal(requests, 0)
  assert.equal(await faceTrackSheet({ ...shot, video: blob }, signal), undefined)
  fake.released()
})

test('普通抽帧保持离线，已授权视觉复核自动提供同镜面部联图，不发送本机检测数据或原视频', async (t) => {
  const fake = clip(t, (ctx) => solid(ctx, 120))
  const p = makeProject({
    title: '测试',
    audience: '',
    prompt: '',
    references: [],
    ratio: '9:16',
    style: presets[0],
    agents: { director: 'codex', writer: 'demo', analyst: 'demo' },
    episodes: [],
  })
  const rendered = { ...shot, video: blob }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    if (url === '/api/face-match')
      return Response.json({ value: { width: 480, height: 480, faces: [box(0.5)] } })
    assert.equal(url, '/api/text')
    const body = JSON.parse(String(init.body))
    assert.deepEqual(
      body.refs.map((r: { name: string }) => r.name),
      ['镜头抽帧', '本镜前排面部对照'],
    )
    assert.match(body.refs[1].data, /^data:image\/jpeg;base64,/)
    assert.doesNotMatch(body.prompt, /confidence|frameId|data:image|synthetic/)
    return Response.json({ value: JSON.stringify({ summary: '正常', issues: [], suggestion: '' }) })
  })
  const { sheet } = await inspectVideo(blob, rendered, signal)
  assert.equal(calls.length, 0)
  await reviewVideo(p, rendered, sheet!, signal)
  assert.deepEqual(calls, [...Array(6).fill('/api/face-match'), '/api/text'])
  assert.equal(fake.times.length, 18)
})

test('本机检测组件缺失时跳过面部联图，保留正常复核', async (t) => {
  const fake = clip(t, (ctx) => solid(ctx, 120))
  const { mock } = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: '缺少检测器' }, { status: 400 }),
  )
  assert.equal(await faceTrackSheet({ ...shot, video: blob }, signal), undefined)
  assert.equal(mock.callCount(), 1)
  fake.released()
})

test('面部辅助检测取消时停止后续抽样并释放视频', async (t) => {
  const fake = clip(t, (ctx) => solid(ctx, 120))
  const stop = new AbortController()
  const { mock } = t.mock.method(globalThis, 'fetch', async () => {
    stop.abort()
    return Response.json({ value: { width: 480, height: 480, faces: [box(0.5)] } })
  })
  await assert.rejects(faceTrackSheet({ ...shot, video: blob }, stop.signal), { name: 'AbortError' })
  assert.equal(mock.callCount(), 1)
  fake.released()
})

const voiced: Shot = {
  ...shot,
  video: blob,
  dubbing: {
    text: '停！停！',
    audio: new Blob(['speech']),
    voice: 'test',
    narration: false,
    timeline: [
      {
        name: '林冬',
        text: '停！停！',
        offscreen: false,
        start: 0.3,
        end: 2.2,
        phrases: [
          { start: 0.3, end: 1.3 },
          { start: 1.6, end: 2.2 },
        ],
      },
    ],
  },
}
test('第二张联图逐声取发声前中后实测秒数，短停顿不会采到下次呼喊', async (t) => {
  const checks = lipCheckpoints(voiced)
  assert.deepEqual(checks[0], {
    speaker: '林冬',
    start: 0.3,
    end: 1.3,
    before: [0.15],
    during: [0.5, 0.8, 1.1],
    after: [1.39, 1.56],
  })
  assert.deepEqual(checks[1].after, [2.29, 2.76])
  const source = clip(t, (ctx, i) => solid(ctx, 50 + i * 10))
  const img = await loadImage((await boundarySheet(undefined, voiced, signal))!)
  assert.equal(img.width, 6 * 286)
  assert.equal(img.height, 2 * 372)
  assert.deepEqual(
    source.times,
    checks.flatMap((c) => [...c.before, ...c.during, ...c.after]),
  )
  source.released()
})

test('空白录音、未测配音、纯旁白和叠声不提供拒收证据，镜头边界不重复取样', () => {
  const dub = voiced.dubbing!,
    line = dub.timeline![0]
  assert.deepEqual(lipCheckpoints({ ...voiced, dubbing: { ...dub, narration: true } }), [])
  assert.deepEqual(lipCheckpoints({ ...voiced, dubbing: { ...dub, timeline: undefined } }), [])
  for (const timeline of [
    [{ ...line, phrases: [] }],
    [{ ...line, offscreen: true }],
    [
      {
        ...line,
        phrases: [
          { start: 0, end: 1 },
          { start: 0.3, end: 0.5 },
          { start: 0.6, end: 0.9 },
        ],
      },
    ],
  ])
    assert.deepEqual(lipCheckpoints({ ...voiced, dubbing: { ...dub, timeline } }), [])
  const timeline = [{ ...line, phrases: [{ start: 0, end: 4 }] }]
  const [row] = lipCheckpoints({ ...voiced, dubbing: { ...dub, timeline } })
  assert.deepEqual(row.before, [])
  assert.deepEqual(row.after, [])
  assert.equal(row.during.length, 3)
})

test('片段截断时不让末帧顶替未出现的发声后证据', async (t) => {
  const source = clip(t, (ctx, i) => solid(ctx, 20 + i * 10), { duration: 2.4 })
  assert.equal(await boundarySheet(undefined, voiced, signal), undefined)
  source.released()
})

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
