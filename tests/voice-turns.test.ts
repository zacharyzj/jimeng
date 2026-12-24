import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { castVoices } from '../src/dubbingVoice.ts'
import type { Project } from '../src/types.ts'
import { dubTurns, lineVoice, parseDialogue } from '../src/voiceTurns.ts'

const project = {
  assets: ['林夏', '林夏', 'Evan'].map((name) => ({ name, kind: 'character' })),
  characterVoices: {
    林夏: { kind: 'preset', voice: 'Serena' },
    evan: { kind: 'preset', voice: 'kokoro:24' },
  },
} as unknown as Project
const cast = castVoices(project)
const lines = parseDialogue('林夏：再见。 Evan: Bye!', ['林夏', 'Evan']).map((line) => ({
  ...line,
  voice: lineVoice(line, cast),
}))
const signal = new AbortController().signal
const noop = () => {}

test('英文对白中的情绪提示和双语字幕不进入配音，不丢失画外角色', () => {
  const dialogue =
    '胖橘Ginger（兴奋，英文配音）：Let’s go!【中文字幕：出发！】\n驯鹿甲（画外，气喘）：Wait!【中文字幕：等等！】'
  assert.deepEqual(parseDialogue(dialogue, ['胖橘Ginger', '驯鹿甲']), [
    { name: '胖橘Ginger', text: 'Let’s go!', offscreen: false },
    { name: '驯鹿甲', text: 'Wait!', offscreen: true },
  ])
})

test('同一行交替对白按角色拆分，画外音保留角色，音效、动作与无对白不朗读', () => {
  const text = [
    '林 夏（低声）：「别走。」eVAN (V.O.): I have to.',
    '林夏：几点？ Evan: 10:30. 旁白：七年后。',
    '△ 他起身。',
    '音效：门响。',
    '[动作] 转身。',
    '无对白。',
    'SFX: rain.',
    '林夏： （画外音）等一下！△ 她站起。',
  ].join('\r\n')
  assert.deepEqual(parseDialogue(text, ['林夏', 'Evan']), [
    { name: '林夏', text: '别走。', offscreen: false },
    { name: 'Evan', text: 'I have to.', offscreen: true },
    { name: '林夏', text: '几点？', offscreen: false },
    { name: 'Evan', text: '10:30.', offscreen: false },
    { name: '旁白', text: '七年后。', offscreen: true },
    { name: '林夏', text: '等一下！', offscreen: true },
  ])
})

test('姓名缺失时仅单人对白自动匹配，旁白和多人镜头不猜测说话人', () => {
  const named = parseDialogue('再见。', ['林夏'])[0]
  assert.equal(lineVoice(named, cast), 'cast:林夏')
  assert.equal(parseDialogue('再见。', ['林夏', 'Evan'])[0].name, '')
  const narrator = parseDialogue('【旁白】那年夏天。', ['林夏'])[0]
  assert.equal(narrator.offscreen, true)
  assert.equal(lineVoice(narrator, cast, 'Uncle_Fu'), 'Uncle_Fu')
  const guest = parseDialogue('O’Neill (quietly): We leave at 10:30.', ['Evan'])[0]
  assert.deepEqual(guest, { name: 'O’Neill', text: 'We leave at 10:30.', offscreen: false })
  assert.equal(lineVoice(guest, cast), 'Vivian')
  assert.equal(parseDialogue('无\nBGM：钢琴\n△ 音效：狗叫。', []).length, 0)
})

// Fixed-level samples allow exact assertions on timing, audio order, silence
// and RIFF padding without launching a speech engine or a browser.
function wav(seconds: number, level: number, hz = 24000, padding = 0) {
  const count = Math.round(hz * seconds)
  const pad = Math.round(hz * padding)
  const b = Buffer.alloc(54 + (count + 2 * pad) * 2)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(hz, 24)
  b.writeUInt32LE(hz * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('JUNK', 36)
  b.writeUInt32LE(1, 40)
  b.write('data', 46)
  b.writeUInt32LE(b.length - 54, 50)
  for (let i = 0; i < count; i++) b.writeInt16LE(level, 54 + 2 * (pad + i))
  return 'data:audio/wav;base64,' + b.toString('base64')
}

function mockSound(t: TestContext, ...results: string[]) {
  const calls: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/sound')
    calls.push(JSON.parse(String(init.body)))
    return Response.json({ value: results.shift() })
  })
  return calls
}

test('依次应用角色音色，按真实样本裁静音、留停顿，合成与镜头等长的 24k 单声道 WAV', async (t) => {
  const calls = mockSound(t, wav(0.5, 4400, 24000, 0.2), wav(0.3, -1200, 16000))
  const progress: number[][] = []
  const { audio, turns } = await dubTurns(project, lines, 2, signal, (a, b) => progress.push([a, b]))
  assert.deepEqual(calls, [
    { kind: 'speech', text: '再见。', voice: 'Serena' },
    { kind: 'speech', text: 'Bye!', voice: 'kokoro:24' },
  ])
  assert.deepEqual(progress, [
    [1, 2],
    [2, 2],
  ])
  assert.deepEqual(turns, [
    { ...lines[0], voiceVersion: 'Serena', start: 0, end: 0.56 },
    { ...lines[1], voiceVersion: 'kokoro:24', start: 0.68, end: 0.98 },
  ])
  assert.equal(audio.type, 'audio/wav')
  const out = Buffer.from(await audio.arrayBuffer())
  assert.equal(out.length, 44 + 2 * 24000 * 2)
  assert.equal(out.readUInt16LE(20), 1)
  assert.equal(out.readUInt16LE(22), 1)
  assert.equal(out.readUInt32LE(24), 24000)
  assert.equal(out.readUInt16LE(34), 16)
  assert.equal(out.readUInt32LE(40), out.length - 44)
  const at = (seconds: number) => out.readInt16LE(44 + Math.round(24000 * seconds) * 2)
  assert.deepEqual([0, 0.2, 0.6, 0.75, 1.1].map(at), [0, 4400, 0, -1200, 0])
})

test('镜头偏短先减少间隔，明确的单句音色优先，过长时不截断、不再调用下一句', async (t) => {
  const calls = mockSound(t, wav(0.5, 800), wav(0.5, 800), wav(1.2, 800))
  const draft = [{ ...lines[0], voice: 'Vivian' }, lines[1]]
  const { turns } = await dubTurns(project, draft, 1.04, signal, noop)
  assert.equal(turns[1].start, 0.54)
  assert.equal(turns[1].end, 1.04)
  assert.equal(turns[0].voiceVersion, 'Vivian')
  assert.deepEqual(project.characterVoices?.林夏, { kind: 'preset', voice: 'Serena' })
  await assert.rejects(dubTurns(project, lines, 1, signal, noop), /精简台词/)
  assert.equal(calls.length, 3)
})

test('中止、已解绑、非法时长和超过段数上限不会继续请求', async (t) => {
  const calls = mockSound(t, wav(0.2, 500))
  const ctrl = new AbortController()
  await assert.rejects(
    dubTurns(project, lines, 2, ctrl.signal, () => ctrl.abort()),
    { name: 'AbortError' },
  )
  await assert.rejects(dubTurns(project, lines, 2, ctrl.signal, noop), { name: 'AbortError' })
  await assert.rejects(dubTurns(project, [{ ...lines[0], voice: 'cast:错误' }], 2, signal, noop), /解绑/)
  await assert.rejects(dubTurns(project, Array(25).fill(lines[0]), 2, signal, noop), /24/)
  await assert.rejects(dubTurns(project, [], 2, signal, noop), /24/)
  await assert.rejects(dubTurns(project, lines, NaN, signal, noop), /时长/)
  assert.equal(calls.length, 1)
})

test('拒绝损坏或完全无声的模型结果', async (t) => {
  mockSound(t, wav(1, 0), wav(1, 100).slice(0, -8))
  await assert.rejects(dubTurns(project, lines, 2, signal, noop), /无声/)
  await assert.rejects(dubTurns(project, lines, 2, signal, noop), /格式/)
})
