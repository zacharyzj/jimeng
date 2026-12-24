import assert from 'node:assert/strict'
import test from 'node:test'
import { planAmbience, renderAmbience } from '../src/ambience.ts'
import type { Shot } from '../src/types.ts'

function shot(scene: string, description = '', seconds = 3, camera = '固定'): Shot {
  return { scene, description, seconds, camera, characters: [], dialogue: '', id: 'test' }
}

const tea = '天台旧茶室'
test('奔跑蹄声分组，有腾空停顿，不叠加人物步伐', () => {
  const p = planAmbience({ body: '', shots: [shot('坡道', '驯鹿疾驰，四蹄刨起粉雪，急促蹄声。')] }, 0)
  assert.ok(!p.labels.includes('脚步'))
  const hoof = p.events.filter((e) => e.kind === 'hoof')
  assert.ok(hoof.length > 15)
  assert.ok(hoof[4].time - hoof[3].time > hoof[1].time - hoof[0].time)
})
test('动作拟音只在对应镜头出现，不提前触发场景注释中的断绳和撞击', async () => {
  const ep = {
    body: '场1-1 日 外 坡道\n环境音：铜铃铛声、麻绳崩断声、沉重撞击。',
    shots: [
      shot('坡道', '坐进雪橇，木板发出吱呀声。'),
      shot('坡道', '粗麻缰绳应声崩断。'),
      shot('坡道', '失去牵引的雪橇倒滑，重重摔落。'),
      shot('屋里', '小狗呼呼大睡，突然汪汪大叫。'),
      shot('屋里', '没有犬吠声。'),
    ],
  }
  const plans = ep.shots.map((_, i) => planAmbience(ep, i))
  assert.deepEqual(plans[0].labels, ['户外底声', '铜铃轻响', '受力吱呀'])
  assert.deepEqual(plans[1].labels, ['户外底声', '绳索断裂'])
  assert.deepEqual(plans[2].labels, ['户外底声', '雪板擦雪', '落地撞击'])
  assert.ok(plans[3].labels.includes('呼噜声') && plans[3].labels.includes('犬吠'))
  assert.ok(!plans[4].labels.includes('犬吠'))
  for (const plan of plans) assert.ok((await renderAmbience(plan)).size > 1000)
})
const episode = {
  body: '场1-1 黄昏 内 天台旧茶室\n环境音：茶壶微弱的余温轻响，窗外楼下老街市集、叫卖声与车铃声隐约传来。\n△ 她开门走向雨中。',
  shots: [
    shot(tea, '旧木茶桌上两只白瓷杯冒着热气，桌上放着合拢的深色旧木盒。', 5),
    shot(tea, '她从木盒上抬起眼，望向画右。', 3, '近景，缓推向木盒'),
    shot(
      tea,
      '她的右手指尖轻搭在木盒盖沿，米白色袖口下露出棉绳。画外传来她深吸一口气的声音。',
      3,
      '特写，桌面左侧斜俯',
    ),
  ],
}

test('茶室三镜共享环境，动作拟音按本镜画面触发，静物和运镜不触发碰撞', () => {
  const [a, b, c] = episode.shots.map((_, i) => planAmbience(episode, i))
  assert.deepEqual(a.labels, ['室内底声', '远处市集人声', '自行车铃', '茶壶轻响'])
  assert.deepEqual(a.labels, b.labels)
  assert.deepEqual(c.labels.slice(4), ['木盒轻触', '呼吸', '衣料摩擦'])
  const [cloth, wood, breath] = [...c.events].sort((x, y) => x.time - y.time)
  assert.deepEqual([cloth.kind, wood.kind, breath.kind], ['cloth', 'wood', 'breath'])
  assert.ok(wood.time - cloth.time > 0.35 && breath.time - wood.time > 0.35)
  assert.deepEqual([a.start, b.start, c.start], [0, 5, 8])
  assert.equal(a.seed, b.seed)
  assert.equal(c.seed, b.seed)
  assert.notEqual(a.fingerprint, b.fingerprint)
  assert.deepEqual(
    [a.fadeIn, a.fadeOut, b.fadeIn, b.fadeOut, c.fadeIn, c.fadeOut],
    [true, false, false, false, false, true],
  )
})

test('剧本分场包括多次回到同一地点，环境声不混用，不读台词猜测动作', () => {
  const scene = {
    body: '场1-1\n日 外 海滩\n环境音：海风与海浪，鸟鸣。\n【场景二：茶室】\n环境声：茶壶轻响。\n林夏：下雨了！\n场1-3 夜 外 海滩\n声音：小雨。',
    shots: [shot('海滩'), shot('茶室'), shot('海滩'), shot('茶室门外')],
  }
  assert.deepEqual(planAmbience(scene, 0).labels, ['户外底声', '风声', '海浪', '鸟鸣'])
  assert.deepEqual(planAmbience(scene, 1).labels, ['室内底声', '茶壶轻响'])
  assert.deepEqual(planAmbience(scene, 2).labels, ['户外底声', '海浪', '雨声'])
  assert.deepEqual(planAmbience(scene, 3).labels, ['户外底声'])
  const changed = { ...scene, body: scene.body.replace('小雨', '自行车铃') }
  assert.equal(planAmbience(scene, 1).fingerprint, planAmbience(changed, 1).fingerprint)
  assert.notEqual(planAmbience(scene, 2).fingerprint, planAmbience(changed, 2).fingerprint)
})

test('听不到的声音、静态衣服与雨具不生成动作音效，显式否定覆盖场级提示', () => {
  const scene = {
    body: '场1 日 外 公园\n环境音：微风和雨声，鸟鸣，车铃。',
    shots: [
      shot('公园', '风声停了，雨已停止，听不见鸟叫和车铃声。穿雨衣的人静立，不碰木盒，脚步声已经消失。'),
      shot('公园', '不远处传来车铃。他走向树下，衣袖擦过信纸，轻轻捏起纸张。'),
    ],
  }
  assert.deepEqual(planAmbience(scene, 0).labels, ['户外底声'])
  const a = planAmbience(scene, 1)
  for (const name of ['自行车铃', '衣料摩擦', '脚步', '纸张沙沙']) assert.ok(a.labels.includes(name), name)
  assert.ok(a.events.filter((e) => e.kind === 'step').length > 2)
})

test('连续换机位不重复敲击，时长变动使同场后续节拍过期', () => {
  const a = shot('茶室', '他轻叩木盒，放下瓷杯。')
  const scene = { body: '', shots: [a, { ...a, camera: '特写' }] }
  assert.deepEqual(planAmbience(scene, 0).labels, ['室内底声', '木盒轻触', '瓷杯轻碰'])
  const next = planAmbience(scene, 1)
  assert.deepEqual(next.labels, ['室内底声'])
  a.seconds = 4
  assert.notEqual(next.fingerprint, planAmbience(scene, 1).fingerprint)
})

test('立体声 PCM WAV 时长和头部正确，保留混音余量，重做可复现', async () => {
  const p = planAmbience(episode, 2)
  const b = await renderAmbience(p)
  const bytes = await b.arrayBuffer()
  const view = new DataView(bytes)
  const size = 48000 * 3 * 4
  assert.equal(b.type, 'audio/wav')
  assert.equal(b.size, 44 + size)
  assert.equal(view.getUint32(40, true), size)
  assert.equal(view.getUint16(20, true), 1)
  assert.equal(view.getUint16(22, true), 2)
  assert.equal(view.getUint32(24, true), 48000)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(Buffer.from(bytes).toString('ascii', 0, 4), 'RIFF')
  assert.equal(Buffer.from(bytes).toString('ascii', 8, 16), 'WAVEfmt ')
  const samples = new Int16Array(bytes, 44)
  const peak = samples.reduce((p, sample) => Math.max(p, Math.abs(sample)), 0)
  assert.ok(peak > 500 && peak < 30000)
  assert.ok(samples.some((s, i) => i % 2 && s !== samples[i - 1]))
  assert.equal(samples.at(-1), 0)
  assert.deepEqual(bytes, await (await renderAmbience(p)).arrayBuffer())
})

test('分镜切点处保留底声、市集与车铃的相位，独立渲染拼合等同一次连续合成', async () => {
  const one = { body: '环境音：风声、市集与远处的车铃。', shots: [shot('林间', '', 2)] }
  const pair = { ...one, shots: [shot('林间', '', 1), shot('林间', '', 1)] }
  const pcm = async (p: ReturnType<typeof planAmbience>) =>
    new Int16Array(await (await renderAmbience(p)).arrayBuffer(), 44)
  const a = await pcm(planAmbience(one, 0))
  const b = await pcm(planAmbience(pair, 0))
  const c = await pcm(planAmbience(pair, 1))
  assert.equal(a.length, b.length + c.length)
  assert.ok(a.every((s, i) => Math.abs(s - (i < b.length ? b[i] : c[i - b.length])) <= 1))
})

test('室内高频底噪足够低，远景人声可辨', async () => {
  const plan = planAmbience(episode, 1)
  async function energy(beds: typeof plan.beds) {
    const pcm = new Int16Array(await (await renderAmbience({ ...plan, beds })).arrayBuffer(), 44)
    const signal = pcm.reduce((a, x) => a + x * x, 0)
    const change = pcm.reduce((a, x, i) => a + (x - (pcm[i - 2] ?? 0)) ** 2, 0)
    return { signal, change }
  }
  const quiet = await energy(['room'])
  const chat = await energy(['room', 'market'])
  assert.ok(quiet.change < quiet.signal * 0.025)
  assert.ok(chat.signal > quiet.signal * 4)
})

test('取消停止合成，拒绝无效时长与镜头号', async () => {
  assert.throws(() => planAmbience(episode, 99))
  assert.throws(() => planAmbience({ body: '', shots: [shot('山顶', '', Number.NaN)] }, 0))
  const controller = new AbortController()
  const task = renderAmbience(planAmbience(episode, 0), controller.signal)
  controller.abort()
  await assert.rejects(task, { name: 'AbortError' })
})
