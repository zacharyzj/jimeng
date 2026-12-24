import assert from 'node:assert/strict'
import test from 'node:test'
import {
  changePost,
  cleanEnhancement,
  exportProfile,
  faceStrength,
  faceSummary,
  lipDraft,
  lipSettings,
  lipSummary,
  playable,
  postInput,
  postSettings,
  postSummary,
  removeLipSync,
  syncEnhancement,
} from '../src/sound.ts'
import type { Shot } from '../src/types.ts'

const shot: Shot = {
  id: '1',
  seconds: 3,
  scene: '',
  characters: [],
  camera: '',
  dialogue: '',
  description: '',
  video: new Blob(['原片']),
}
const processed = {
  video: new Blob(['超分与补帧']),
  width: 960,
  height: 1708,
  fps: 32,
  seconds: 3,
  deflicker: false,
  upscale: true,
  interpolate: true,
}

test('默认 LatentSync 全镜，保留已存 MuseTalk，口型窗口允许从零开始，偏移只接受 ±300 毫秒内的整数', () => {
  const draft = lipDraft()
  assert.deepEqual(lipSettings(draft, 3), { value: { model: 'latentsync' } })
  assert.equal(lipDraft({ model: 'musetalk' }).model, 'musetalk')
  for (const offsetMs of [-300, 300]) {
    const saved = { model: 'latentsync' as const, start: 0, end: 3, offsetMs }
    assert.deepEqual(lipSettings(lipDraft(saved), 3), { value: saved })
    assert.equal(lipSummary(saved), '0–3 秒 · ' + (offsetMs > 0 ? '+' : '') + offsetMs + ' 毫秒')
  }
  for (const invalid of [
    { start: '0' },
    { end: '2' },
    { start: '-1', end: '2' },
    { start: '0.5', end: '0.5' },
    { start: '1', end: '3.1' },
    { offsetMs: '-301' },
    { offsetMs: '300.1' },
    { offsetMs: '0.5' },
  ])
    assert.ok(lipSettings({ ...draft, ...invalid }, 3).error)
})

test('画面增强始终处理口型或原视频，播放器与导出优先使用处理结果', () => {
  const synced = new Blob(['已对口型'])
  for (const source of [shot, { ...shot, synced }]) {
    const result = { ...source, processed }
    assert.equal(postInput(result), source.synced || source.video)
    assert.equal(playable(result), processed.video)
    assert.equal(playable({ ...result, processed: undefined }), postInput(result))
  }
})

test('增强后同步保留未改口型的底片，重做和撤销只清理依赖该底片的结果', () => {
  const synced = new Blob(['增强后口型'])
  const current: Shot = { ...shot, synced, processed, lipSync: { model: 'latentsync', afterPost: true } }
  assert.equal(cleanEnhancement({ ...shot, processed }), processed)
  assert.equal(cleanEnhancement(current), processed)
  assert.equal(playable(current), synced)
  assert.equal(postInput(current), shot.video)
  assert.deepEqual(exportProfile([current]), { size: 1708, fps: 32 })
  const removed = { ...current, ...removeLipSync(current) }
  assert.equal(removed.lipSync, undefined)
  assert.equal(removed.synced, undefined)
  assert.equal(playable(removed), processed.video)
  const replacement = { ...processed, video: new Blob(['再次增强']) }
  const replaced = { ...current, ...changePost(current, replacement) }
  assert.equal(replaced.synced, undefined)
  assert.equal(replaced.lipSync, undefined)
  assert.equal(playable(replaced), replacement.video)
  assert.equal(playable({ ...current, ...changePost(current) }), shot.video)
  for (const model of ['latentsync', 'musetalk'] as const) {
    const dirty: Shot = { ...current, lipSync: { model } }
    assert.equal(cleanEnhancement(dirty), undefined)
    assert.equal(postInput(dirty), synced)
    assert.equal(playable(dirty), processed.video)
    assert.equal(playable({ ...dirty, ...removeLipSync(dirty) }), shot.video)
    assert.equal(playable({ ...dirty, ...changePost(dirty) }), synced)
  }
})

test('未处理的项目沿用旧导出规格，混剪使用已增强镜头的最大长边和帧率', () => {
  assert.deepEqual(exportProfile([shot]), { size: 1280, fps: 24 })
  const vertical = { ...shot, processed }
  assert.deepEqual(exportProfile([vertical]), { size: 1708, fps: 32 })
  const h = { ...processed, width: 2560, height: 1440, fps: 24, interpolate: false, deflicker: true }
  assert.deepEqual(exportProfile([shot, { ...shot, processed: h }, vertical]), { size: 2560, fps: 32 })
  assert.equal(postSummary(h), '减闪 · 2× 超分 · 2560×1440 · 24 fps')
})

test('KEEP 默认关闭，兼容旧请求，自动口型只复用修复选项相同的底片', () => {
  const plain = { deflicker: false, interpolate: true, upscale: true }
  assert.deepEqual(postSettings(processed), plain)
  assert.deepEqual(postSettings({ ...plain, restoreFaces: false, faceStrength: 0.85 }), plain)
  const keep = { ...plain, restoreFaces: true }
  const full = { ...processed, ...keep, faceStrength: 0.6 }
  assert.deepEqual(postSettings(full), { ...keep, faceStrength: 0.6 })
  assert.equal(faceStrength(keep), 0.6)
  for (const value of [0, -1, NaN, 1.01]) assert.equal(faceStrength({ ...keep, faceStrength: value }), 0.6)
  for (const value of [0.1, 0.75, 1]) assert.equal(faceStrength({ ...keep, faceStrength: value }), value)
  assert.equal(syncEnhancement(processed, plain), processed)
  assert.equal(syncEnhancement(processed, keep), undefined)
  assert.equal(syncEnhancement(full, keep), full)
  assert.equal(syncEnhancement(full, { ...keep, faceStrength: 0.75 }), undefined)
  assert.equal(syncEnhancement(full, plain), undefined)
  assert.equal(syncEnhancement({ ...full, deflicker: true }, keep), undefined)
  assert.match(postSummary(full), /KEEP 人脸修复 60% · 2× 补帧 · 2× 超分/)
  const faceReport = { tracks: 0, frames: 0, faces: 0, skipped: 3 }
  assert.match(postSummary({ ...full, faceReport }), /KEEP 未修复人脸/)
  assert.match(faceSummary(faceReport), /未找到可修复的人脸.*跳过 3 处/)
})
