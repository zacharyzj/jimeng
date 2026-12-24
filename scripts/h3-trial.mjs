// node scripts/h3-trial.mjs .local/jobs/h3-example.json [--render]
// { "frame":"r1-frame", "ratio":"9:16", "resolution":"576p", "seconds":3, "prompt":"...", "seed":3771094 }
// Resolution defaults to 480p. Change the trial name for each sampling size.
// Optional "speech":"line" guides motion with line.wav. The MP4 itself stays silent.
// The default is offline validation. Re-run --render with the same JSON to retrieve an interrupted job.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { h3Model } from '../src/media.ts'
import { h3AudioVae, h3Dimensions, h3Files, h3Workflow } from '../server/h3-workflow.ts'
import { checkedSpeech } from '../server/wan-input.ts'

const ports = [8191, 8000, 8188]
const [source, option, ...extra] = process.argv.slice(2)
if (!source?.endsWith('.json') || (option !== undefined && option !== '--render') || extra.length)
  throw Error('用法 node scripts/h3-trial.mjs <试验名.json> [--render]')
const file = resolve(source)
const dir = dirname(file)
const name = basename(file, '.json')
const receiptFile = join(dir, name + '.receipt.json')
const outputFile = join(dir, name + '.mp4')
const validName = (v) => typeof v === 'string' && /^[\p{L}\p{N}_-]{1,100}$/u.test(v)
if (!validName(name)) throw Error('试验名只允许字母、汉字、数字、下划线和短横线。')
function read(path, limit) {
  const stat = lstatSync(path)
  if (!stat.isFile() || !stat.size || stat.size > limit) throw Error('文件大小或类型无效 ' + basename(path))
  return readFileSync(path)
}
const json = (path) =>
  JSON.parse(
    read(path, 1024 ** 2)
      .toString('utf8')
      .replace(/^\uFEFF/, ''),
  )
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const config = json(file)
if (
  !config ||
  typeof config !== 'object' ||
  Array.isArray(config) ||
  Object.keys(config).some(
    (key) => !['frame', 'ratio', 'resolution', 'seconds', 'prompt', 'seed', 'speech'].includes(key),
  )
)
  throw Error('H3 试验仅接受 frame、ratio、resolution、seconds、prompt、seed 和可选的 speech。')
const { frame, ratio = '9:16', resolution = '480p', seconds = 3, prompt, seed, speech } = config
if (!validName(frame)) throw Error('frame 请填写同目录的 PNG 文件名，不含路径或扩展名。')
if (typeof ratio !== 'string') throw Error('请填写有效的画面比例，例如 9:16。')
if (typeof prompt !== 'string' || !prompt.trim()) throw Error('缺少 prompt。')
if (!Number.isSafeInteger(seed) || seed < 0) throw Error('seed 请填写非负安全整数。')
const png = read(join(dir, frame + '.png'), 12 * 1024 ** 2)
if (
  png.length < 57 ||
  png.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
  !png.readUInt32BE(16) ||
  !png.readUInt32BE(20) ||
  !png.includes('IDAT') ||
  png.toString('hex', png.length - 12) !== '0000000049454e44ae426082'
)
  throw Error('首帧 PNG 文件不完整。')
function readSpeech(prefix) {
  if (!validName(prefix)) throw Error('speech 请填写同目录的 WAV 文件名，不含路径或扩展名。')
  const wav = read(join(dir, prefix + '.wav'), 1024 ** 2)
  return checkedSpeech(wav.toString('base64'), seconds, 'H3')
}
const h3Speech = speech === undefined ? undefined : readSpeech(speech)
const request = {
  model: h3Model.id,
  seconds,
  ratio,
  resolution,
  prompt,
  frame: { mime_type: 'image/png', data: png.toString('base64') },
  ...(h3Speech ? { h3Speech } : {}),
}

// Check both the graph built offline and the actual graph returned on recovery.
function profile(workflow) {
  const nodes = Object.values(workflow ?? {})
  const inputs = (type) => nodes.find((node) => node.class_type === type)?.inputs
  const source = (link) => (Array.isArray(link) && link[1] === 0 ? workflow[link[0]] : undefined)
  const guide = source(inputs('BasicGuider')?.conditioning)
  const vae = source(guide?.inputs.audio_vae)
  if (
    h3Speech
      ? guide?.class_type !== 'MiniMaxH3AddGuide' ||
        source(guide.inputs.audio)?.class_type !== 'LoadAudio' ||
        vae?.class_type !== 'VAELoader' ||
        vae.inputs.vae_name !== h3AudioVae
      : inputs('MiniMaxH3AddGuide') || inputs('LoadAudio')
  )
    throw Error('H3 工作流与本次试验的语音引导设置不符。')
  const fps = inputs('CreateVideo')?.fps
  const steps = inputs('BasicScheduler')?.steps
  const sample = inputs('MiniMaxH3ImageToVideo')
  const anchor = source(sample?.first_frame)?.inputs
  const output = source(inputs('CreateVideo')?.images)?.inputs
  const { w, h, width, height } = h3Dimensions(request)
  const sampledFrames = sample?.length
  const frames = inputs('ImageFromBatch')?.length
  if (
    fps !== 24 ||
    steps !== 8 ||
    frames !== seconds * fps ||
    sampledFrames !== Math.ceil((frames - 5) / 17) * 17 + 5 ||
    sample?.width !== width ||
    sample?.height !== height ||
    anchor?.width !== width ||
    anchor?.height !== height ||
    output?.width !== w ||
    output?.height !== h ||
    sample?.prompt !== prompt ||
    inputs('UNETLoader')?.unet_name !== h3Files.unet ||
    inputs('LoraLoaderModelOnly')?.lora_name !== h3Files.turbo ||
    inputs('CreateVideo').audio !== undefined ||
    inputs('RandomNoise')?.noise_seed !== seed
  )
    throw Error('工作流与 H3 无声视频试验参数不符。')
  return {
    model: request.model,
    resolution: request.resolution,
    width: w,
    height: h,
    sampledWidth: width,
    sampledHeight: height,
    fps,
    steps,
    sampledFrames,
    frames,
    audio: false,
    ...(h3Speech ? { speechGuide: true } : {}),
  }
}
const settings = profile(
  h3Workflow({
    image: 'frame.png',
    prefix: 'muxu/trial',
    prompt,
    ratio,
    resolution,
    seconds,
    seed,
    ...(h3Speech ? { audio: 'line.wav' } : {}),
  }),
)
// The trial must never reserve IDs in the user's desktop workspace.
process.env.MUXU_STUDIO_HOME = join(dir, '.h3-trial')
const { describeLocalVideo } = await import('../server/local-video.ts')
const { fingerprint, inputs } = describeLocalVideo(request, seed)
if (h3Speech && inputs.speech !== sha(Buffer.from(h3Speech, 'base64')))
  throw Error('当前本机服务未记录 H3 引导音频摘要，已停止试验。')
const previous = existsSync(receiptFile) ? json(receiptFile) : undefined
if (
  previous &&
  (previous.name !== name || previous.fingerprint !== fingerprint || previous.seed !== seed || !previous.id)
)
  throw Error('已有试验的输入或种子不匹配，请保留原记录并换用新的试验名。')
const existing = existsSync(outputFile)
if (
  existing &&
  (!previous?.recipe?.outputHash || sha(read(outputFile, 128 * 1024 ** 2)) !== previous.recipe.outputHash)
)
  throw Error('同名 MP4 无法通过原任务的摘要校验，已保留原文件。')
const trial = { name, settings, seconds, ratio, seed, fingerprint, inputs }
if (!option) console.log(JSON.stringify({ validated: true, ...trial, existing, priorState: previous?.state }))
else await render()

function save(record, create = false) {
  const target = create ? receiptFile : receiptFile + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(target, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true })
    if (!create) renameSync(target, receiptFile)
  } finally {
    if (!create && existsSync(target)) unlinkSync(target)
  }
}

async function idle(port, signal) {
  while (true) {
    const response = await fetch('http://127.0.0.1:' + port + '/queue', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      redirect: 'error',
    })
    if (!response.ok) throw Error('无法确认 ' + port + ' 端口的队列状态。')
    const q = await response.json()
    if (!Array.isArray(q.queue_running) || !Array.isArray(q.queue_pending)) throw Error('队列格式不正确。')
    if (!q.queue_running.length && !q.queue_pending.length) return
    await sleep(3500, undefined, { signal })
  }
}

async function render() {
  const { comfyStatus, comfyVideo, localVideoStatus } = await import('../server/comfy.ts')
  const signal = AbortSignal.timeout(2 * 60 * 60 * 1000)
  const id = previous?.id || randomUUID()
  const report = ({ port, totalSeconds, renderSeconds, recovered }) =>
    console.log(
      JSON.stringify({
        name,
        id,
        port,
        existing,
        recovered,
        totalSeconds,
        renderSeconds,
        outputFile,
        receiptFile,
      }),
    )
  if (existing) {
    if (previous.state !== 'done') save({ ...previous, state: 'done' })
    const status = await localVideoStatus({ id }, signal)
    if (status.cached && status.recipe?.outputHash === previous.recipe.outputHash)
      await localVideoStatus({ id, action: 'ack' }, signal)
    return report(previous)
  }
  let record = previous
  let result
  if (previous) {
    // Query only the reserved ID, even when ComfyUI is temporarily offline.
    do {
      result = await localVideoStatus({ id, action: 'fetch' }, signal)
      if (result.state === 'pending') await sleep(3500, undefined, { signal })
    } while (result.state === 'pending')
    if (!result.video) throw Error(result.detail + ' 已保留记录，未重复提交。')
  } else {
    const status = (await comfyStatus(signal, undefined, !!h3Speech)).videos?.[request.model]
    if (!status?.ready || !ports.includes(status.port))
      throw Error(status?.detail || '未检测到已运行的本机 H3 服务，请检查 8191、8000 或 8188 端口。')
    if (h3Speech && status.h3Audio !== true)
      throw Error('当前 H3 实例缺少语音引导节点或音频 VAE，未提交任务。')
    await idle(status.port, signal)
    record = { ...trial, id, port: status.port, startedAt: new Date().toISOString(), state: 'pending' }
    save(record, true)
    console.log(JSON.stringify(record))
    const video = await comfyVideo({ ...request, localRun: { id, seed } }, signal)
    result = { ...(await localVideoStatus({ id }, signal)), video }
  }
  const { state, recipe, port, promptId, video } = result
  const bytes = Buffer.from(video.split(',')[1], 'base64')
  if (
    state !== 'done' ||
    recipe?.fingerprint !== fingerprint ||
    recipe.inputs?.speech !== inputs.speech ||
    recipe.outputHash !== sha(bytes) ||
    !ports.includes(port) ||
    bytes.toString('ascii', 4, 8) !== 'ftyp'
  )
    throw Error('取回的视频与任务、输入或输出摘要不符，已保留记录。')
  const elapsed = (start, end) => (Date.parse(end) - Date.parse(start)) / 1000
  // On recovery these wall times include any delay before reconnecting.
  const final = {
    ...record,
    settings: profile(recipe.workflow),
    recipe,
    port,
    promptId,
    totalSeconds: elapsed(record.startedAt, recipe.completedAt),
    renderSeconds: elapsed(recipe.submittedAt, recipe.completedAt),
    recovered: !!previous,
    state: 'saving',
  }
  save(final)
  // Publish a fully flushed file exclusively. An interrupted write leaves the
  // cached job available for another --render and cannot overwrite a prior MP4.
  const temporary = outputFile + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, bytes, { flag: 'wx', flush: true })
    linkSync(temporary, outputFile)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
  save({ ...final, state: 'done' })
  await localVideoStatus({ id, action: 'ack' }, signal)
  report(final)
}
