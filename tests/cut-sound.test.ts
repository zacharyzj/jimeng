import assert from 'node:assert/strict'
import test from 'node:test'
import { smoothAmbience } from '../src/cutSound.ts'

const plan = { seconds: 3, events: [] }
function bed(value: number) {
  const channels = [new Float32Array(3000).fill(value), new Float32Array(3000).fill(-value / 2)]
  return { length: 3000, sampleRate: 1000, numberOfChannels: 2, getChannelData: (c: number) => channels[c] }
}

test('导出时只平滑同场环境底声的前 120 毫秒，保持立体声和相邻镜头时钟', () => {
  const prior = smoothAmbience(bed(0.02), 1, undefined, plan)
  assert.ok(prior)
  for (const volume of [0.5, 2]) {
    const b = bed(0.02)
    const next = smoothAmbience(b, volume, prior, plan)
    const x = b.getChannelData(0)
    assert.ok(next && Math.abs(next.level / prior.level - volume) < 1e-6)
    assert.equal(x.length, 3000)
    assert.deepEqual(x.slice(120), new Float32Array(2880).fill(0.02))
    assert.ok(Math.abs(x[0] * volume - 0.02) < 1e-6)
    assert.ok(Math.abs(x[10] * volume - 0.02) < Math.abs(x[60] * volume - 0.02))
    assert.ok(Math.abs(x[60] * volume - 0.02) < Math.abs(x[120] * volume - 0.02))
    assert.equal(x[60] * -0.5, b.getChannelData(1)[60])
    assert.ok(x[10] / x[120] >= 2 / 3 && x[10] / x[120] <= 1.5)
  }
})

test('同电平但切点波形明显断开时只修首 8 毫秒，不改变整体底声响度', () => {
  const previous = bed(0.02)
  previous.getChannelData(0)[2999] = -0.04
  const prior = smoothAmbience(previous, 1, undefined, plan)
  const b = bed(0.02)
  const x = b.getChannelData(0)
  const before = x.slice()
  smoothAmbience(b, 1, prior, plan)
  assert.equal(x[0], Math.fround(-0.04))
  assert.deepEqual(x.slice(8), before.slice(8))
})

test('同场已匹配的底声与换场、静音、拟音和不稳定切点均跳过电平平滑', () => {
  const prior = smoothAmbience(bed(0.02), 1, undefined, plan)
  const spike = bed(0.05)
  spike.getChannelData(0)[42] = 0.8
  const ramp = bed(0.05)
  ramp.getChannelData(0).fill(0.18, 0, 20)
  const out = bed(0.02)
  out.getChannelData(1)[2999] = 0.95
  assert.equal(smoothAmbience(out, 1, undefined, plan), undefined)
  assert.equal(smoothAmbience(bed(0.02), 1, undefined, { ...plan, events: [{ time: 2.8 }] }), undefined)
  for (const [b, volume, prev, events] of [
    [bed(0.021), 1, prior, []],
    [bed(0.05), 1, undefined, []],
    [bed(0.05), 0, prior, []],
    [bed(0.05), 1, prior, [{ time: 0.1 }]],
    [spike, 1, prior, []],
    [ramp, 1, prior, []],
    [bed(0), 1, prior, []],
  ] as const) {
    const before = b.getChannelData(0).slice()
    smoothAmbience(b, volume, prev, { ...plan, events })
    assert.deepEqual(b.getChannelData(0), before)
  }
})
