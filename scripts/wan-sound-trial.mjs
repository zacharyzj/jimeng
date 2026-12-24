// One local Wan S2V trial. Omit --render to validate inputs without contacting ComfyUI.
// node scripts/wan-sound-trial.mjs .local/jobs/wan-sound-example.json [--render]
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { wanSoundModel } from '../src/media.ts'
import { checkedSoundInput } from '../server/wan-input.ts'
import { wanSoundWorkflow } from '../server/wan-sound.ts'

const [source, option, ...extra] = process.argv.slice(2)
if (!source?.endsWith('.json') || (option !== undefined && option !== '--render') || extra.length)
  throw Error('用法 node scripts/wan-sound-trial.mjs <试验名.json> [--render]')
const file = resolve(source)
const dir = dirname(file)
const stem = basename(file, '.json')
const receiptFile = join(dir, stem + '.receipt.json')
const outputFile = join(dir, stem + '.mp4')
const validName = (value) => typeof value === 'string' && /^[\p{L}\p{N}_-]{1,100}$/u.test(value)
if (!validName(stem)) throw Error('试验名只允许字母、汉字、数字、下划线和短横线。')
function read(path, max = 1024 ** 2) {
  const stat = lstatSync(path)
  if (!stat.isFile() || !stat.size || stat.size > max) throw Error('文件大小或类型不正确 ' + basename(path))
  return readFileSync(path)
}
function load(prefix, ext) {
  if (!validName(prefix)) throw Error('输入文件请填写同目录文件名前缀，不要带路径或扩展名。')
  const data = read(join(dir, prefix + ext), 12 * 1024 ** 2)
  if (ext === '.png' && data.toString('hex', 0, 8) !== '89504e470d0a1a0a')
    throw Error(prefix + ' 需要 PNG 文件。')
  return data.toString('base64')
}
const config = JSON.parse(
  read(file)
    .toString('utf8')
    .replace(/^\uFEFF/, ''),
)
const {
  prompt,
  seed,
  frame,
  seconds = 3,
  speech = 'line',
  pose,
  motion,
  speechStrength,
  poseStrength,
  ratio = '9:16',
} = config
if (typeof prompt !== 'string' || !prompt.trim()) throw Error('缺少 prompt。')
const s2v = checkedSoundInput(
  {
    speech: speech === null ? undefined : load(speech, '.wav'),
    pose: pose == null ? undefined : load(pose, '.png'),
    motion: motion == null ? undefined : load(motion, '.png'),
    speechStrength,
    poseStrength,
  },
  seconds,
)
const request = {
  model: wanSoundModel.id,
  seconds,
  ratio,
  resolution: '480p',
  prompt,
  frame: { mime_type: 'image/png', data: load(frame, '.png') },
  s2v,
  requireOptimizedSound: true,
}
// Run the real workflow builder for validation without submitting the graph.
wanSoundWorkflow({
  seconds,
  ratio,
  seed,
  prompt,
  image: 'frame.png',
  prefix: 'muxu/trial',
  audio: s2v.speech ? 'line.wav' : undefined,
  pose: s2v.pose ? 'pose.png' : undefined,
  motion: s2v.motion ? 'motion.png' : undefined,
  speechStrength,
  poseStrength,
})

// Keep trials separate from the desktop and its projects.
process.env.MUXU_STUDIO_HOME = join(dir, '.wan-trial')
const { describeLocalVideo } = await import('../server/local-video.ts')
const { comfyStatus, comfyVideo, localVideoStatus } = await import('../server/comfy.ts')
const { fingerprint, inputs } = describeLocalVideo(request, seed)
const previous = existsSync(receiptFile) ? JSON.parse(read(receiptFile).toString('utf8')) : undefined
if (previous && (previous.fingerprint !== fingerprint || previous.seed !== seed || !previous.id))
  throw Error('此试验的输入、文件摘要或种子已改变，请使用新配置文件名。')
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const existing = existsSync(outputFile)
if (
  existing &&
  (!previous?.recipe?.outputHash || sha(read(outputFile, 128 * 1024 ** 2)) !== previous.recipe.outputHash)
)
  throw Error('已有同名视频且无法确认归属，已保留原片，请更换试验名。')
if (!option) {
  console.log(
    JSON.stringify({ validated: true, name: stem, seconds, ratio, seed, fingerprint, inputs, existing }),
  )
  process.exitCode = 0
} else {
  await render()
}

function save(record, create = false) {
  const target = create ? receiptFile : receiptFile + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(target, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true })
    if (!create) renameSync(target, receiptFile)
  } finally {
    if (!create && existsSync(target)) unlinkSync(target)
  }
}
async function idle(signal) {
  while (true) {
    const response = await fetch('http://127.0.0.1:8000/queue', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      redirect: 'error',
    })
    if (!response.ok) throw Error('无法确认 8000 端口队列状态。')
    const q = await response.json()
    if (!Array.isArray(q.queue_running) || !Array.isArray(q.queue_pending)) throw Error('队列格式不正确。')
    if (!q.queue_running.length && !q.queue_pending.length) return
    await sleep(3500, undefined, { signal })
  }
}
async function render() {
  const signal = AbortSignal.timeout(2 * 60 * 60 * 1000)
  const id = previous?.id || randomUUID()
  if (existing) {
    if (previous.state !== 'done') save({ ...previous, state: 'done' })
    const status = await localVideoStatus({ id }, signal)
    if (status.cached) await localVideoStatus({ id, action: 'ack' }, signal)
    console.log(
      JSON.stringify({
        name: stem,
        id,
        existing: true,
        totalSeconds: previous.totalSeconds,
        outputFile,
        receiptFile,
      }),
    )
    return
  }
  let record = previous
  let video
  if (previous) {
    // No resubmission on restart. Resume only by looking up the reserved job.
    let result = await localVideoStatus({ id, action: 'fetch' }, signal)
    while (result.state === 'pending') {
      await sleep(3500, undefined, { signal })
      result = await localVideoStatus({ id, action: 'fetch' }, signal)
    }
    if (!result.video) throw Error(result.detail + ' 已停止，未重复提交。')
    video = result.video
  } else {
    const status = (await comfyStatus(signal)).videos?.[request.model]
    if (!status?.ready || status.port !== 8000 || !status.soundOptimized)
      throw Error('请先启动 8000 端口优化版 S2V。')
    if ((s2v.poseStrength || s2v.speechStrength) && !status.wanDeltas) throw Error('缺少 S2V 权重增量。')
    await idle(signal)
    record = {
      id,
      seed,
      name: stem,
      fingerprint,
      inputs,
      state: 'pending',
      startedAt: new Date().toISOString(),
    }
    save(record, true)
    console.log(JSON.stringify(record))
    video = await comfyVideo({ ...request, localRun: { id, seed } }, signal)
  }
  const { state, recipe, port, promptId } = await localVideoStatus({ id }, signal)
  const bytes = Buffer.from(video.split(',')[1], 'base64')
  if (
    state !== 'done' ||
    recipe?.fingerprint !== fingerprint ||
    recipe.outputHash !== sha(bytes) ||
    port !== 8000 ||
    !recipe.environment?.soundOptimized
  )
    throw Error('任务结果和输入记录或服务不匹配，已保留记录。')
  const elapsed = (start, end) => (Date.parse(end) - Date.parse(start)) / 1000
  const totalSeconds = elapsed(record.startedAt, recipe.completedAt)
  const renderSeconds = elapsed(recipe.submittedAt, recipe.completedAt)
  // Persist the confirmed output hash before writing the MP4. A relaunch after
  // either write can verify ownership without overwriting an existing file.
  const final = {
    ...record,
    recipe,
    port,
    promptId,
    totalSeconds,
    renderSeconds,
    recovered: !!previous,
    state: 'saving',
  }
  save(final)
  writeFileSync(outputFile, bytes, { flag: 'wx', flush: true })
  save({ ...final, state: 'done' })
  await localVideoStatus({ id, action: 'ack' }, signal)
  console.log(
    JSON.stringify({
      name: stem,
      id,
      totalSeconds,
      renderSeconds,
      outputFile,
      receiptFile,
      recovered: !!previous,
    }),
  )
}
