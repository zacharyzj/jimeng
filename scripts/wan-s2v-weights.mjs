// Two reversible, model-specific weight deltas. Only BF16 convolution kernels
// from the verified S2V file are read. Never rewrite the main checkpoint.
import { open, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const digest = (data) => createHash('sha256').update(data).digest('hex')
export function deltaValues(values, temporal) {
  const diff = new Float32Array(values.length)
  if (!temporal) {
    for (let i = 0; i < values.length; i++) diff[i] = values[i] * 0.2
  } else {
    assert.equal(values.length % 3, 0)
    for (let i = 0; i < values.length; i += 3) {
      // Sharpen the 3-tap causal filter without shifting its DC response.
      const avg = (values[i] + values[i + 1] + values[i + 2]) / 3
      for (let j = i; j < i + 3; j++) diff[j] = 0.12 * (values[j] - avg)
    }
  }
  return diff
}
async function exact(f, bytes, offset) {
  const b = Buffer.allocUnsafe(bytes)
  assert.equal((await f.read(b, 0, bytes, offset)).bytesRead, bytes)
  return b
}
export async function buildWanDeltas(models) {
  const f = await open(join(models, 'diffusion_models', 'wan2.2_s2v_14B_fp8_scaled.safetensors'), 'r')
  try {
    const n = Number((await exact(f, 8, 0)).readBigUInt64LE())
    assert.ok(n >= 1 && n <= 1024 * 1024)
    const keys = JSON.parse((await exact(f, n, 8)).toString())
    const dest = join(models, 'loras')
    await mkdir(dest, { recursive: true })
    for (const [name, key, shape] of [
      ['speech', 'casual_audio_encoder.encoder.conv1_local.conv', [5120, 1024, 3]],
      ['pose', 'cond_encoder', [5120, 16, 1, 2, 2]],
    ]) {
      const t = keys[key + '.weight']
      assert.equal(t?.dtype, 'BF16')
      assert.deepEqual(t.shape, shape)
      const size = shape.reduce((a, b) => a * b)
      assert.equal(t.data_offsets[1] - t.data_offsets[0], size * 2)
      const raw = await exact(f, size * 2, n + 8 + t.data_offsets[0])
      const values = new Float32Array(size)
      const bits = new Uint32Array(values.buffer)
      for (let i = 0; i < size; i++) {
        bits[i] = raw.readUInt16LE(2 * i) << 16
        if (!Number.isFinite(values[i])) throw Error('模型张量包含无效数值。')
      }
      const data = Buffer.from(deltaValues(values, name === 'speech').buffer)
      const json = JSON.stringify({
        ['diffusion_model.' + key + '.diff']: { dtype: 'F32', shape, data_offsets: [0, data.length] },
      })
      const header = Buffer.from(json.padEnd(Math.ceil(json.length / 8) * 8))
      const len = Buffer.alloc(8)
      len.writeBigUInt64LE(BigInt(header.length))
      const out = join(dest, 'muxu_s2v_' + name + '_v1.safetensors')
      const bytes = Buffer.concat([len, header, data])
      try {
        await writeFile(out, bytes, { flag: 'wx' })
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
      }
      assert.equal(digest(await readFile(out)), digest(bytes), '同名增量权重不匹配，未覆盖 ' + out)
      console.log('S2V 权重增量', name, shape, digest(bytes))
    }
  } finally {
    await f.close()
  }
}
