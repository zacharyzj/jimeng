import { strict as assert } from 'node:assert'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { renderLocal, soundRequest, soundStatus } from './local-render.ts'
import { referenceWav } from '../src/characterVoice.ts'
import { voiceCatalog } from '../src/voiceCatalog.ts'

test('本机显卡任务串行运行，排队时取消不会启动模型，失败后正常继续', async () => {
  const order: number[] = []
  const c = new AbortController()
  const signal = new AbortController().signal
  const first = renderLocal(signal, async () => {
    order.push(1)
    await new Promise((r) => setTimeout(r, 15))
    order.push(2)
    throw Error('failed')
  })
  const next = renderLocal(c.signal, async () => {
    order.push(3)
  })
  c.abort()
  const last = renderLocal(signal, async () => {
    order.push(4)
  })
  const results = await Promise.allSettled([first, next, last])
  assert.deepEqual(
    results.map((r) => r.status),
    ['rejected', 'rejected', 'fulfilled'],
  )
  assert.equal(results[1].status === 'rejected' && results[1].reason, c.signal.reason)
  assert.deepEqual(order, [1, 2, 4])
})

test('已取消的本机声音任务保留原始原因，不启动计时或检查组件', async (t) => {
  const timer = t.mock.method(AbortSignal, 'timeout')
  const signal = AbortSignal.abort()
  for (const data of [
    { kind: 'speech', voice: 'Vivian', text: '测试' },
    { kind: 'sync', video: '视频', audio: '音频' },
    { kind: 'music', prompt: '钢琴', seconds: 30 },
    { kind: 'postprocess', video: '视频', deflicker: true },
  ]) {
    await assert.rejects(soundRequest(data, signal), (error: unknown) => error === signal.reason)
  }
  assert.equal(timer.mock.callCount(), 0)
})

test('组件状态探测最多等待 20 秒，出队后配音与配乐各 60 分钟、口型与视频后期各 90 分钟', async (t) => {
  const delays: number[] = []
  t.mock.method(fs, 'existsSync', () => true)
  // Expire before invoke can spawn a local Python interpreter, even on machines with models installed.
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    delays.push(ms)
    return AbortSignal.abort(new DOMException('timeout', 'TimeoutError'))
  })
  const { postprocess } = await soundStatus()
  assert.equal(postprocess.ready, false)
  assert.match(postprocess.detail, /local:postprocess/)
  assert.deepEqual(delays, [20_000, 20_000, 20_000, 20_000, 20_000])
  delays.length = 0
  const signal = new AbortController().signal
  const first = renderLocal(signal, async () => assert.deepEqual(delays, []))
  const speech = soundRequest({ kind: 'speech', voice: 'Vivian', text: '测试' }, signal)
  const music = soundRequest({ kind: 'music', prompt: '钢琴', seconds: 30 }, signal)
  const sync = soundRequest({ kind: 'sync', audio: '音频', video: '视频' }, signal)
  const post = soundRequest({ kind: 'postprocess', video: '视频', interpolate: true }, signal)
  await Promise.all([
    first,
    assert.rejects(speech, /本机配音等待超时.*60 分钟/),
    assert.rejects(music, /本机背景音乐生成等待超时.*60 分钟/),
    assert.rejects(sync, /本机口型同步等待超时.*90 分钟/),
    assert.rejects(post, /本机视频后期等待超时.*90 分钟/),
  ])
  assert.deepEqual(delays, [60 * 60_000, 60 * 60_000, 90 * 60_000, 90 * 60_000])
  assert.equal(signal.aborted, false)
})

const source = Buffer.from('00000018667479706d703432', 'hex')
const clip = 'data:video/mp4;base64,' + source.toString('base64')
const movie = Buffer.concat([source, Buffer.alloc(64)])
const profile = { width: 960, height: 1708, seconds: 5, fps: 32 }

// Fake only the Python worker. Exercise real job directories, inputs, output checks and cleanup.
function worker(
  t: TestContext,
  script: string,
  status: object,
  run: (data: Record<string, string>) => object,
) {
  const python =
    script === 'postprocess.py'
      ? join('ComfyUI_windows_portable', 'python_embeded', 'python.exe')
      : join('python311', 'Scripts', 'python.exe')
  t.mock.method(fs, 'existsSync', (file: string) => file.endsWith(script) || file.endsWith(python))
  t.mock.method(childProcess, 'spawn', (cmd: string, args: string[], settings: { windowsHide: boolean }) => {
    assert.ok(cmd.endsWith(python))
    assert.equal(settings.windowsHide, true)
    assert.equal(basename(args.at(-2)!), script)
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
    child.stdin.once('data', (value: Buffer) => {
      const data = JSON.parse(value.toString())
      child.stdout.end(JSON.stringify(args.at(-1) === 'run' ? run(data) : status) + '\n')
      queueMicrotask(() => child.emit('close', 0))
    })
    return child
  })
}

function videoWorker(t: TestContext, script = 'postprocess.py') {
  const status = { ready: true, detail: '可用', deflicker: true, upscale: true, interpolate: true }
  const result = { ok: true, ...profile }
  const jobs: {
    input: string
    output: string
    bytes: Buffer
    mouth?: unknown
    segments?: unknown
    offsetMs?: number
  }[] = []
  worker(t, script, status, (data) => {
    const input = script === 'musetalk.py' ? data.video : data.input
    jobs.push({ ...data, input, output: data.output, bytes: fs.readFileSync(input) })
    fs.writeFileSync(data.output, movie)
    return result
  })
  return { status, jobs, result }
}

async function referenceClip(seconds = 3) {
  const length = 24000 * seconds
  const audio = referenceWav({
    length,
    sampleRate: 24000,
    numberOfChannels: 1,
    getChannelData: () => new Float32Array(length).fill(0.25),
  })
  return Buffer.from(await audio.arrayBuffer())
}
const wavUrl = (data: Buffer) => 'data:audio/wav;base64,' + data.toString('base64')

test('Kokoro 在未安装千问时独立运行，严格限定 36 个中英文音色且不接收外部编号', async (t) => {
  const wav = await referenceClip()
  const ids: string[] = []
  worker(t, 'kokoro.py', { ready: true }, (data) => {
    ids.push(data.voice)
    assert.deepEqual(Object.keys(data).sort(), ['output', 'text', 'voice'])
    fs.writeFileSync(data.output, wav)
    return { ok: true }
  })
  const { speech, kokoro, clone } = await soundStatus()
  assert.equal(speech.ready, false)
  assert.equal(clone.ready, false)
  assert.equal(kokoro.ready, true)
  const speak = (voice: string) =>
    soundRequest({ kind: 'speech', voice, text: '台词' }, new AbortController().signal)
  for (const voice of [
    'kokoro:00',
    'kokoro:28',
    'kokoro:44',
    'kokoro:53',
    'kokoro:1.0',
    'kokoro:-1',
    'Kokoro:45',
  ])
    await assert.rejects(speak(voice), /有效的预设/)
  await assert.rejects(speak('Ryan'), /local:speech/)
  const expected = [...Array(28).keys(), 45, 46, 47, 48, 49, 50, 51, 52].map((sid) => 'kokoro:' + sid)
  assert.deepEqual(
    voiceCatalog
      .filter((item) => item.source === 'Kokoro')
      .map((item) => item.id)
      .sort(),
    [...expected].sort(),
  )
  for (const id of expected) await speak(id)
  assert.deepEqual(ids, expected)
})

test('两款千问模型独立就绪，缺 Base 不回退至预设，参考音仅写入当前任务并清理', async (t) => {
  const wav = await referenceClip()
  const reference = wavUrl(wav)
  const jobs: Record<string, string>[] = []
  const status = { ready: true, clone: { ready: false } }
  worker(t, 'qwen-tts.py', status, (data) => {
    jobs.push(data)
    if (data.reference) {
      assert.equal(data.reference, join(dirname(data.output), 'reference.wav'))
      assert.deepEqual(fs.readFileSync(data.reference), wav)
      assert.equal(Object.hasOwn(data, 'voice'), false)
    }
    fs.writeFileSync(data.output, wav)
    return { ok: true }
  })
  const speech = (extra: object) =>
    soundRequest({ kind: 'speech', text: '测试', ...extra }, new AbortController().signal)
  const first = await soundStatus()
  assert.equal(first.speech.ready, true)
  assert.equal(first.clone.ready, false)
  assert.equal(first.kokoro.ready, false)
  await assert.rejects(speech({ voice: 'kokoro:0' }), /local:kokoro/)
  await assert.rejects(speech({ voice: 'Vivian', reference }), /Base.*--part clone/)
  assert.equal(jobs.length, 0)
  assert.equal(await speech({ voice: 'Vivian' }), reference)
  assert.equal(jobs[0].voice, 'Vivian')
  assert.equal(Object.hasOwn(jobs[0], 'reference'), false)
  status.ready = false
  status.clone.ready = true
  const second = await soundStatus()
  assert.equal(second.speech.ready, false)
  assert.equal(second.clone.ready, true)
  assert.equal(await speech({ reference }), reference)
  assert.equal(jobs[1].referenceText, '')
  await speech({ reference, voice: 'Vivian', referenceText: ' 原文 ' })
  assert.equal(jobs[2].referenceText, '原文')
  for (const { output } of jobs)
    assert.equal(fs.statSync(dirname(output), { throwIfNoEntry: false }), undefined)
})

test('参考音拒绝外部地址、任意路径、静音、异常采样参数、时长及错误原文', async (t) => {
  const exists = t.mock.method(fs, 'existsSync', () => false)
  const speech = (extra: object) =>
    soundRequest({ kind: 'speech', text: '测试', ...extra }, new AbortController().signal)
  const wav = await referenceClip()
  const invalid = (offset: number, value: number) => {
    const file = Buffer.from(wav)
    file.writeUInt16LE(value, offset)
    return wavUrl(file)
  }
  const short = Buffer.from(wav)
  short.writeUInt32LE(3 * 48000 - 2, 40)
  const long = Buffer.concat([await referenceClip(20), Buffer.alloc(2)])
  long.writeUInt32LE(long.length - 8, 4)
  long.writeUInt32LE(long.length - 44, 40)
  for (const reference of [
    null,
    '',
    'https://example.invalid/a.wav',
    'D:/a.wav',
    clip,
    wavUrl(short),
    wavUrl(long),
    wavUrl(Buffer.from(wav).fill(0, 44)),
    invalid(22, 2),
    invalid(24, 16000),
    invalid(34, 8),
  ])
    await assert.rejects(speech({ reference }), /参考音频/)
  for (const referenceText of [123, '长'.repeat(601)])
    await assert.rejects(speech({ reference: wavUrl(wav), referenceText }), /参考音频原文/)
  assert.equal(exists.mock.callCount(), 0)
})

test('口型同步兼容自动定位，手动定位仅传递合法的中心坐标和嘴唇宽度', async (t) => {
  const { jobs } = videoWorker(t, 'musetalk.py')
  const audio = 'data:audio/wav;base64,' + Buffer.from('RIFF0000WAVE').toString('base64')
  const sync = (extra: object) =>
    soundRequest({ kind: 'sync', video: clip, audio, ...extra }, new AbortController().signal)
  await sync({})
  assert.equal(Object.hasOwn(jobs[0], 'mouth'), false)
  for (const mouth of [
    { x: 0.005, y: 0.5, width: 0.01 },
    { x: 0.775, y: 0.4, width: 0.45 },
  ]) {
    await sync({ mouth: { ...mouth, extra: 'ignore' } })
    assert.deepEqual(jobs.at(-1)?.mouth, mouth)
  }
})

test('口型模型单独检测，校准参数只传白名单字段，缺模型不回退', async (t) => {
  const { jobs, status } = videoWorker(t, 'musetalk.py')
  const audio = 'data:audio/wav;base64,' + Buffer.from('RIFF0000WAVE').toString('base64')
  const sync = (extra: object) =>
    soundRequest({ kind: 'sync', video: clip, audio, ...extra }, new AbortController().signal)
  assert.equal((await soundStatus()).latentsync.ready, false)
  await assert.rejects(sync({ model: 'latentsync' }), /LatentSync/)
  for (const invalid of [
    { model: 'untrusted' },
    { offsetMs: 301 },
    { offsetMs: -20.5 },
    { start: 1 },
    { end: 1 },
    { start: 0, end: 31 },
    { start: 0.25, end: 0.1 },
  ])
    await assert.rejects(sync(invalid), /口型/)
  assert.equal(jobs.length, 0)
  Object.assign(status, { latentsync: { ready: true, detail: '可用' } })
  assert.equal((await soundStatus()).latentsync.ready, true)
  await sync({ model: 'latentsync', start: 0.12, end: 1.3, offsetMs: -80, modelPath: 'ignore' })
  assert.deepEqual(jobs[0], { ...jobs[0], model: 'latentsync', start: 0.12, end: 1.3, offsetMs: -80 })
  assert.equal(Object.hasOwn(jobs[0], 'modelPath'), false)
})

test('多人分段只发时间和位置，拒绝旧组件、混用单人参数、时间重叠或缺失嘴部', async (t) => {
  const { jobs, status } = videoWorker(t, 'musetalk.py')
  const audio = 'data:audio/wav;base64,' + Buffer.from('RIFF0000WAVE').toString('base64')
  const mouth = { x: 0.2, y: 0.5, width: 0.1 }
  const a = { start: 0, end: 1, mouth }
  const b = { start: 1, end: 2, mouth: { ...mouth, x: 0.7 } }
  const sync = (segments: unknown, extra: object = {}) =>
    soundRequest(
      { kind: 'sync', model: 'latentsync', video: clip, audio, segments, ...extra },
      new AbortController().signal,
    )
  Object.assign(status, { latentsync: { ready: true } })
  await assert.rejects(sync([a, b]), /不支持分段/)
  Object.assign(status, { segmented: true })
  assert.equal((await soundStatus()).latentsync.segmented, true)
  for (const invalid of [
    null,
    [],
    [null],
    [b, a],
    [a, a],
    [{ ...a, mouth: undefined }],
    [{ ...a, end: 31 }],
    Array(25).fill(a),
  ])
    await assert.rejects(sync(invalid), /口型|分段|嘴部|画内/)
  for (const extra of [{ model: 'musetalk' }, { mouth }, { start: 0, end: 2 }])
    await assert.rejects(sync([a, b], extra), /分段/)
  assert.equal(jobs.length, 0)
  await sync([{ ...a, name: '角色', extra: 'ignore' }, b], { offsetMs: 60 })
  assert.equal(jobs.length, 1)
  assert.deepEqual(jobs[0].segments, [a, b])
  assert.equal(jobs[0].offsetMs, 60)
})

test('嘴部定位拒绝无效数值和越界端点，校验失败不启动组件', async (t) => {
  const exists = t.mock.method(fs, 'existsSync', () => false)
  const valid = { x: 0.5, y: 0.5, width: 0.1 }
  for (const mouth of [
    null,
    [],
    {},
    'auto',
    ...[
      { x: 0 },
      { x: 1 },
      { y: 0 },
      { y: 1 },
      { x: 0.04 },
      { x: 0.96 },
      { width: 0.009 },
      { width: 0.451 },
      { width: '0.1' },
      { y: NaN },
      { x: Infinity },
    ].map((patch) => ({ ...valid, ...patch })),
  ]) {
    await assert.rejects(
      soundRequest({ kind: 'sync', audio: '音频', video: clip, mouth }, new AbortController().signal),
      /嘴部定位/,
    )
  }
  assert.equal(exists.mock.callCount(), 0)
})

test('镜头后期组合只接受服务器分配的路径，保留输出参数并清理临时文件', async (t) => {
  const { jobs } = videoWorker(t)
  const options = { deflicker: true, interpolate: true, upscale: true }
  const request = { kind: 'postprocess', video: clip, input: 'D:/other', output: 'D:/source', ...options }
  const response = await soundRequest(request, new AbortController().signal)
  assert.deepEqual(response, { ...profile, video: 'data:video/mp4;base64,' + movie.toString('base64') })
  assert.equal(jobs.length, 1)
  const directory = dirname(jobs[0].input)
  assert.match(basename(directory), /^postprocess-/)
  assert.equal(basename(dirname(directory)), 'jobs')
  assert.deepEqual(jobs[0], {
    ...options,
    input: join(directory, 'input.mp4'),
    output: join(directory, 'output.mp4'),
    bytes: source,
  })
  assert.equal(fs.statSync(directory, { throwIfNoEntry: false }), undefined)
})

test('缺超分模型时可单独减闪，拒绝选中未就绪项、无效开关及非视频素材', async (t) => {
  const { jobs, status } = videoWorker(t)
  status.upscale = false
  assert.deepEqual((await soundStatus()).postprocess, status)
  const post = (data: object) =>
    soundRequest({ kind: 'postprocess', video: clip, ...data }, new AbortController().signal)
  await assert.rejects(post({}), /至少选择/)
  await assert.rejects(post({ interpolate: 'true' }), /选项格式/)
  await assert.rejects(post({ upscale: true, deflicker: true }), /超分辨率未就绪/)
  await assert.rejects(post({ deflicker: true, video: 'D:/file.mp4' }), /格式不支持/)
  await assert.rejects(post({ deflicker: true, video: 'data:video/mp4;base64,AAAA' }), /无效/)
  assert.equal(jobs.length, 0)
  await post({ deflicker: true, video: 'data:video/webm;base64,GkXfow==' })
  assert.equal(jobs.length, 1)
  assert.equal(basename(jobs[0].input), 'input.webm')
  assert.deepEqual(jobs[0].bytes, Buffer.from('1a45dfa3', 'hex'))
})

test('拒绝缺失或超出范围的后期视频参数，错误后清理任务并继续队列', async (t) => {
  const { jobs, result } = videoWorker(t)
  const input = { kind: 'postprocess', video: clip, upscale: true }
  for (const invalid of [{ fps: 0 }, { height: 4000 }, { seconds: null }, { seconds: 61 }, { width: 2.5 }]) {
    Object.assign(result, profile, invalid)
    await assert.rejects(soundRequest(input, new AbortController().signal), /分辨率、帧率或时长/)
    assert.equal(fs.statSync(dirname(jobs.at(-1)!.input), { throwIfNoEntry: false }), undefined)
  }
})

test('本机音频接口拒绝未知脚本、任意音色和超长配乐', async () => {
  const signal = new AbortController().signal
  for (const data of [
    { kind: 'cmd' },
    { kind: 'speech', voice: '__proto__', text: '测试' },
    { kind: 'music', prompt: '测试', seconds: 121 },
    { kind: 'sync', video: 'D:/file' },
  ])
    await assert.rejects(soundRequest(data, signal))
})
