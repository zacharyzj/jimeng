import assert from 'node:assert/strict'
import test from 'node:test'
import { splitRecording } from '../src/splitRecording.ts'

// Alternating quiet / active intervals in milliseconds. The input amplitudes
// distinguish even adjacent phrases and expose accidental resampling.
function reading(...lengths: number[]) {
  const data = new Int16Array(lengths.reduce((sum, n) => sum + n * 24, 0))
  let offset = 0
  for (const [i, n] of lengths.entries()) {
    if (i % 2) data.fill(4000 + i * 100, offset, offset + n * 24)
    offset += n * 24
  }
  return data
}

test('停顿按全组语速取舍，长停与句内换气保留，原始采样点不变', () => {
  const pcm = reading(400, 300, 1200, 600, 500, 500, 450, 400, 300, 800, 400)
  const splits = splitRecording(pcm, [
    '《起居注》白纸黑字记着，',
    '焦尸也早验明正身了。',
    '满皇城，谁人不知？',
  ])
  assert.equal(splits.length, 3)
  assert.ok(splits[0].start < 0.4 && splits[0].end > 2.5 && splits[0].end < 3)
  assert.ok(splits[1].start > 2.5 && splits[1].start < 3 && splits[1].end > 4.35 && splits[1].end < 4.65)
  assert.ok(splits[2].start > 4.35 && splits[2].start < 4.65 && splits[2].end > 5.45)
  for (const [i, part] of splits.entries()) {
    assert.deepEqual(part.samples, pcm.slice(Math.round(part.start * 24000), Math.round(part.end * 24000)))
    if (i) assert.ok(part.start >= splits[i - 1].end)
  }
})

test('相似的静音候选要求可靠词界，处理英文撇号、中文标点和轻微时间误差', () => {
  const pcm = reading(100, 400, 200, 400, 200, 400, 100)
  const texts = ["Don't!", '别。']
  assert.throws(() => splitRecording(pcm, texts), /更小的组/)
  const cuts = splitRecording(pcm, texts, [
    { start: 0.1, end: 0.51, text: 'don' },
    { start: 0.7, end: 1.11, text: 'T' },
    { start: 1.31, end: 1.7, text: '别' },
  ])
  assert.ok(cuts[0].end > 1.1 && cuts[0].end <= cuts[1].start && cuts[1].start < 1.3)
})

test('有词界时可用短停，不能把时间戳直接当作强制切点', () => {
  const words = [
    { text: '来', start: 0.1, end: 0.51 },
    { text: '吧', start: 0.55, end: 0.94 },
  ]
  const texts = ['来。', '吧！']
  const pcm = reading(100, 400, 60, 400, 100)
  assert.throws(() => splitRecording(pcm, texts), /停顿不足/)
  const [a, b] = splitRecording(pcm, texts, words)
  assert.equal(a.end, 0.53)
  assert.equal(b.start, 0.53)
  assert.throws(() => splitRecording(reading(100, 860, 100), texts, words), /停顿/)
  assert.throws(() => splitRecording(pcm, texts, words.slice(0, 1)), /逐词对齐/)
  assert.throws(() => splitRecording(pcm, texts, [{ text: '来吧', start: 0.1, end: 0.94 }]), /完整句界/)
  assert.throws(() => splitRecording(pcm, texts, [words[1], words[0]]), /逐词对齐/)
})

test('单句去外部静音，不切内部停顿，拒绝过多台词和无效音频', () => {
  const pcm = reading(800, 400, 1000, 400, 700)
  const [part] = splitRecording(pcm, ['I see, thanks.'])
  assert.equal(part.start, 0.7)
  assert.equal(part.end, 2.7)
  assert.deepEqual(
    splitRecording(pcm.slice(800 * 24, 2600 * 24), ['好'])[0].samples,
    pcm.slice(800 * 24, 2600 * 24),
  )
  assert.throws(() => splitRecording(pcm, Array(9).fill('好')), /8 句/)
  assert.throws(() => splitRecording(pcm, ['……']), /有效台词/)
  assert.throws(() => splitRecording(new Int16Array(48000), ['好']), /无声/)
  assert.throws(() => splitRecording(reading(130, 20, 80), ['好']), /足够/)
})

test('八句中英文连录可切，句间轻微底噪不会改变采样时钟', () => {
  const texts = ['走！', 'Wait…', '好。', 'Come!', '上，', 'Stop.', '停？', 'Go!']
  const pcm = reading(300, ...texts.flatMap(() => [350, 500]))
  for (let i = 0; i < pcm.length; i++) if (!pcm[i]) pcm[i] = (i % 43) - 21
  const cuts = splitRecording(pcm, texts)
  assert.equal(cuts.length, 8)
  for (const [i, cut] of cuts.entries()) {
    const start = (200 + 850 * i) * 24
    assert.equal(cut.start, start / 24000)
    assert.deepEqual(cut.samples, pcm.slice(start, start + 550 * 24))
  }
})
