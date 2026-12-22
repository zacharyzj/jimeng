import assert from 'node:assert/strict'
import test from 'node:test'
import { emptyEpisode, makeProject, presets, restore } from '../src/project.ts'

test('恢复历史稿只替换剧本文字，逐集保留现有镜头、配音、口型视频和配乐', () => {
  const p = makeProject({
    title: '初稿',
    prompt: '',
    audience: '',
    ratio: '9:16',
    style: presets[0],
    references: [],
    agents: { writer: 'demo', analyst: 'demo', director: 'demo' },
    episodes: ['相逢', '再见'].map((title) => ({ ...emptyEpisode(), title, outline: title, body: title })),
  })
  const original = p.versions[0]
  p.title = '改稿'
  p.assets.push({ id: 'a', kind: 'scene', name: '车站', variant: '', description: '', episodes: [1] })
  p.episodes = p.episodes.map((e, i) => ({
    title: e.title + '改',
    outline: e.outline + '改',
    body: e.body + '改',
    shotSource: e.body + '改',
    music: { prompt: e.title, volume: 0.3, audio: new Blob([e.title]) },
    shots: [
      {
        id: String(i),
        scene: '车站',
        characters: [],
        camera: '近景',
        description: e.title,
        dialogue: '你好',
        seconds: 3,
        video: new Blob(['原片']),
        synced: new Blob(['口型']),
        dubbing: { text: '你好', voice: 'Vivian', narration: false, audio: new Blob(['配音']) },
      },
    ],
  }))

  const restored = restore(p, original)
  assert.equal(restored.title, original.title)
  assert.equal(restored.assets, p.assets)
  assert.equal(restored.stale, true)
  assert.equal(restored.episodes.length, 2)
  restored.episodes.forEach((e, i) => {
    const current = p.episodes[i]
    assert.equal(e.music, current.music)
    assert.equal(e.shots, current.shots)
    assert.equal(e.shotSource, current.shotSource)
    assert.deepEqual(restored.versions[0].episodes[i], original.episodes[i])
    // The saved pre-restore revision should contain no media payloads.
    assert.deepEqual(restored.versions[1].episodes[i], {
      title: current.title,
      outline: current.outline,
      body: current.body,
      shots: [],
    })
  })
  assert.deepEqual(restore(restored, restored.versions[1]).episodes, p.episodes)
})
