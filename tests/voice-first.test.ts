import test from 'node:test'
import assert from 'node:assert/strict'
import type { Project, Shot } from '../src/types.ts'
import { sequenceReadings, withPacing, shotBounds, type Reading } from '../src/voicePacing.ts'
import { speechRequest, voiceVersion } from '../src/dubbingVoice.ts'
import { prepareEpisodeVoices, targetsForVoices } from '../src/voiceFirst.ts'
import { shotTimeline, voiceIssue } from '../src/shotTimeline.ts'
import { wav } from '../src/voiceTurns.ts'
import { makeProject, presets } from '../src/project.ts'

const shot: Shot = {
  id: 'a',
  description: '来人',
  scene: '门前',
  camera: '侧面',
  characters: ['陈姑姑'],
  dialogue: '陈姑姑：莫急！先等等。',
  seconds: 3,
}
const reading = (n: number): Reading => ({
  name: '陈姑姑',
  text: '莫急！',
  voice: 'Vivian',
  voiceVersion: 'Vivian',
  group: 0,
  offscreen: false,
  samples: new Int16Array(n * 24000).fill(3800),
  instruct: '轻声',
})
const limits = { min: 3, max: 5 }
test('voice first sizes a shot from actual samples, groups sentences and leaves their PCM unchanged', async () => {
  const r = sequenceReadings(
    [reading(1.5), { ...reading(2), text: '先等等。' }],
    ['莫急！先等等。'],
    3,
    limits,
  )
  assert.equal(r.seconds, 4)
  assert.equal(r.performance.lines.length, 2)
  assert.equal(r.turns.length, 1)
  assert.equal(r.turns[0].text, '莫急！先等等。')
  const pcm = new Int16Array(await r.audio.arrayBuffer(), 44)
  assert.equal(pcm.length, 96000)
  assert.equal(pcm.filter((n) => n === 3800).length, 84000)
  assert.equal(r.performance.lines[1].start, 1.796)
  const s = withPacing({ ...shot, cues: [{ kind: 'turn', start: 1.5, source: 'plan' }] }, 4)
  assert.equal(s.cues?.[0].start, 2)
  assert.equal(sequenceReadings([reading(1)], ['莫急！'], 5, limits).seconds, 3)
  assert.equal(sequenceReadings([reading(5)], ['莫急！'], 3, limits).seconds, 5)
  assert.throws(() => sequenceReadings([reading(5.3)], ['莫急！'], 3, limits), /拆分/)
})

test('existing clips and poses keep their length and designed voices never silently switch engines', async () => {
  for (const s of [
    { ...shot, video: new Blob() },
    { ...shot, s2v: { pose: new Blob() } },
  ]) {
    assert.equal(shotBounds({} as Project, s, true).max, 3)
    assert.throws(() => withPacing(s, 4))
  }
  const v = { kind: 'preset', voice: 'Vivian', acting: '老年女声', design: true } as const
  const encode = async () => ''
  await assert.rejects(speechRequest('cast:陈姑姑', v, '别动', encode), /声线设定/)
  assert.deepEqual(await speechRequest('cast:陈姑姑', v, '别动', encode, '老年女声。轻声'), {
    kind: 'speech',
    text: '别动',
    voice: 'Vivian',
    design: v.acting,
    instruct: '老年女声。轻声',
  })
  assert.notEqual(voiceVersion('Vivian', v), voiceVersion('Vivian', { ...v, acting: '年轻女声' }))
})

test('episode performs before rendering, saves each shot independently, preserves cast and stops on cancellation', async (t) => {
  const p = makeProject({
    title: '剧集',
    prompt: '',
    audience: '',
    ratio: '9:16',
    style: presets[0],
    references: [],
    agents: { director: 'codex', writer: 'demo', analyst: 'demo' },
    episodes: [
      {
        title: '一',
        outline: '',
        body: '',
        shots: [
          shot,
          { ...shot, id: 'b', video: new Blob() },
          { ...shot, id: 'c', dialogue: '' },
          { ...shot, id: 'd' },
          { ...shot, id: 'e' },
        ],
        subtitles: { enabled: true, shots: { e: { text: '手工' } } },
      },
    ],
  })
  p.assets = [{ kind: 'character', name: '陈姑姑', description: '', variant: '', episodes: [1], id: 'c' }]
  p.characterVoices = { 陈姑姑: { kind: 'preset', voice: 'Vivian', acting: '老年女声', design: true } }
  const signal = new AbortController()
  const ep = p.episodes[0]
  assert.deepEqual(targetsForVoices(ep), [0, 3])
  const audio =
    'data:audio/wav;base64,' + Buffer.from(await wav(reading(1.75).samples).arrayBuffer()).toString('base64')
  const events: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body))
    events.push(url)
    if (url === '/api/text')
      return Response.json({
        value: JSON.stringify({
          lines: [
            { id: 1, instruct: '急切地说' },
            { id: 2, instruct: '放慢' },
          ],
        }),
      })
    assert.equal(request.design, '老年女声')
    assert.equal(request.instruct, events.length === 2 ? '老年女声。急切地说' : '老年女声。放慢')
    assert.equal(request.text, events.length === 2 ? '莫急！' : '先等等。')
    return Response.json({ value: audio })
  })
  let saved: Shot[] = []
  await assert.rejects(
    prepareEpisodeVoices(
      p,
      ep,
      signal.signal,
      false,
      () => {},
      (shots) => {
        saved = shots
        signal.abort()
      },
    ),
    /abort/i,
  )
  assert.deepEqual(events, ['/api/text', '/api/sound', '/api/sound'])
  assert.equal(saved[0].seconds, 4)
  assert.equal(voiceIssue(p, saved[0]), '')
  assert.equal(shotTimeline(saved[0]).performance?.length, 2)
  assert.match(voiceIssue(p, { ...saved[0], voiceDirection: '改变语气' }), /重新生成/)
  assert.equal(saved[1], ep.shots[1])
  assert.equal(saved[3].dubbing, undefined)
})
