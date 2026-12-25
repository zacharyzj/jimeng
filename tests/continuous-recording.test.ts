import test from 'node:test'
import assert from 'node:assert/strict'
import { makeProject, presets } from '../src/project.ts'
import { parseDialogue, wav } from '../src/voiceTurns.ts'
import { prepareEpisodeVoices, performShot } from '../src/voiceFirst.ts'
import { voiceIssue, shotTimeline } from '../src/shotTimeline.ts'
import type { Shot } from '../src/types.ts'

function project(lines: string[]) {
  const shots = lines.map((dialogue, i) => ({
    id: String(i),
    scene: '宫道',
    description: '低声问',
    camera: '近景',
    seconds: 3,
    characters: ['周掌印', '沈知微'],
    dialogue,
  }))
  const p = makeProject({
    title: '试音',
    prompt: '',
    audience: '',
    ratio: '9:16',
    style: presets[0],
    references: [],
    agents: { director: 'codex', writer: 'demo', analyst: 'demo' },
    episodes: [{ title: '一', outline: '', body: '', shots }],
  })
  p.assets = ['周掌印', '沈知微'].map((name) => ({
    id: name,
    name,
    kind: 'character',
    variant: '',
    description: '',
    episodes: [1],
  }))
  p.characterVoices = {
    周掌印: { kind: 'preset', voice: 'Serena', design: true, acting: '老年女声' },
    沈知微: { kind: 'preset', voice: 'Serena' },
  }
  return p
}

async function audio(...values: number[]) {
  const pcm = new Int16Array(values.length * 24000 - 6000)
  values.forEach((v, i) => pcm.fill(v, i * 24000, i * 24000 + 18000))
  return Response.json({
    value: 'data:audio/wav;base64,' + Buffer.from(await wav(pcm).arrayBuffer()).toString('base64'),
  })
}

const run = (
  p: ReturnType<typeof project>,
  save: (s: Shot[]) => void,
  signal = new AbortController().signal,
) => prepareEpisodeVoices(p, p.episodes[0], signal, false, () => {}, save, true)
const direction = (...notes: string[]) =>
  Response.json({
    value: JSON.stringify({
      instruct: '年长威严',
      lines: notes.map((instruct, i) => ({ id: i + 1, instruct })),
    }),
  })

test('interleaved speakers sharing a preset keep separate takes, attribution, instructions and PCM', async (t) => {
  const p = project(['（厉声）站住！', '沈知微：怎么？', '周掌印（画外音）：别动。', '沈知微：是我。'])
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const req = JSON.parse(String(init.body))
    if (url === '/api/text') {
      if (req.directorReview) return Response.json({ value: '{"speakers":[{"line":1,"name":"周掌印"}]}' })
      return direction('厉声急促', '放轻声音')
    }
    assert.equal(url, '/api/sound')
    assert.match(req.instruct, /厉声急促.*放轻声音/)
    calls.push(req.text)
    return req.design ? audio(4500, 4100) : audio(3500, 3100)
  })
  let final: Shot[] = []
  const commits: number[] = []
  await run(p, (shots) => {
    final = shots
    commits.push(shots.filter((s) => s.dubbing).length)
  })
  assert.deepEqual(commits, [1, 2, 3, 4])
  assert.deepEqual(calls, ['站住！\n别动。', '怎么？\n是我。'])
  const ids = final.map((s) => s.dubbing!.performance!.lines[0].recording!.id)
  assert.equal(ids[0], ids[2])
  assert.equal(ids[1], ids[3])
  assert.notEqual(ids[0], ids[1])
  for (const [i, shot] of final.entries()) {
    const dub = shot.dubbing!
    const parsed = parseDialogue(dub.dialogue!.source, shot.characters, true)[0]
    assert.equal(parsed.name, dub.dialogue!.turns[0].name)
    assert.equal(parsed.offscreen, i === 2)
    assert.equal(voiceIssue(p, shot), '')
    assert.equal(
      new Int16Array(await dub.audio.arrayBuffer(), 44).find((v) => v !== 0),
      [4500, 3500, 4100, 3100][i],
    )
    assert.ok(!('recording' in shotTimeline(shot).performance![0]))
  }
  assert.match(final[0].dubbing!.dialogue!.source, /周掌印.*厉声/)
  assert.equal(final[0].dialogue, '（厉声）站住！')
})

test('a missing acoustic break retries as smaller recordings, never on cancellation or provider failure', async (t) => {
  const p = project(['周掌印：停下。', '周掌印：别走。'])
  const texts: string[] = []
  let result: Shot[] = []
  const ctrl = new AbortController()
  let mode = ''
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/text') return direction('急促', '冷淡')
    const req = JSON.parse(String(init.body))
    texts.push(req.text)
    if (mode === 'fail') throw Error('provider error')
    if (mode === 'stop') ctrl.abort()
    return audio(1200)
  })
  await run(p, (shots) => (result = shots))
  assert.deepEqual(texts, ['停下。\n别走。', '停下。', '别走。'])
  assert.ok(result.every((shot) => shot.dubbing?.performance?.lines[0].recording?.retry))
  mode = 'fail'
  await assert.rejects(run(p, () => assert.fail('unexpected save')))
  assert.equal(texts.length, 4)
  mode = 'stop'
  await assert.rejects(
    run(p, () => assert.fail('unexpected save'), ctrl.signal),
    /abort/i,
  )
  assert.equal(texts.length, 5)
})

test('a 5s locked clip retains existing footage and both split phrases without doubling the gap', async (t) => {
  const p = project(['周掌印：等下！回来！'])
  const pcm = new Int16Array(120000).fill(2000)
  pcm.fill(0, 57600, 62400)
  const uri = 'data:audio/wav;base64,' + Buffer.from(await wav(pcm).arrayBuffer()).toString('base64')
  const shot = {
    ...p.episodes[0].shots[0],
    seconds: 5,
    video: new Blob(['video']),
    quality: { duration: 5 + 1 / 24 },
  } as Shot
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    url === '/api/text' ? direction('喊', '急') : Response.json({ value: uri }),
  )
  const out = await performShot(p, shot, {
    lines: [{ name: '周掌印', text: '等下！回来！', offscreen: false, voice: 'cast:周掌印' }],
    continuous: true,
    delivery: 'auto',
    follow: true,
    align: false,
    signal: new AbortController().signal,
    progress: () => {},
  })
  assert.equal(out.seconds, 5)
  assert.equal(out.video, shot.video)
  assert.equal(out.dubbing?.performance?.recorded, 5)
  assert.deepEqual(new Int16Array(await out.dubbing!.audio.arrayBuffer(), 44), pcm)
})
