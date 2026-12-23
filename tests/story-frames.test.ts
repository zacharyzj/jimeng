import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { emptyEpisode, makeProject } from '../src/project.ts'
import { drawStoryFrame } from '../src/storyFrames.ts'
import type { Asset, MediaAgent, Reference, Shot } from '../src/types.ts'

const image = (name: string) => 'data:image/png;base64,' + btoa(name)
const signal = new AbortController().signal

function fixture(agent: MediaAgent) {
  const shot: Shot = {
    id: 'shot',
    scene: '码头',
    camera: '平视中景',
    description: '小夏抬起右手，向渡轮挥手告别。',
    characters: ['小夏'],
    dialogue: '小夏：再见。',
    seconds: 4,
  }
  const p = makeProject({
    title: '告别',
    prompt: '',
    audience: '',
    references: [],
    ratio: '9:16',
    style: { name: '写实', prompt: '柔和逆光', image: image('style') },
    agents: { writer: 'demo', analyst: 'demo', director: 'codex' },
    episodes: [emptyEpisode(), { ...emptyEpisode(), shots: [shot], body: '其他剧本情节' }],
  })
  p.mediaAgents = { image: agent, video: { provider: 'customVideo' } }
  p.memoryEnabled = false
  p.memory = '未启用记忆'
  const actor = (id: string, name: string, variant: string, episode: number): Asset => ({
    id,
    kind: 'character',
    name,
    variant,
    episodes: [episode],
    image: image(id),
    description: variant + '造型',
  })
  p.assets = [
    actor('other', '阿明', '白衫', 2),
    actor('old', '小夏', '蓝裙', 1),
    actor('lead', '小夏', '黄衣', 2),
    {
      id: 'scene',
      kind: 'scene',
      name: '码头',
      variant: '傍晚',
      description: '木栏杆',
      episodes: [],
      image: image('scene'),
    },
  ]
  return { p, shot }
}

function mockImages(t: TestContext, respond = () => image('result')) {
  const calls: (MediaAgent & { ratio: string; prompt: string; refs: Reference[] })[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    assert.equal(path, '/api/image')
    assert.ok(options.signal)
    calls.push(JSON.parse(String(options.body)))
    return Response.json({ value: respond() })
  })
  return calls
}

test('首帧按本集选角与场景，关键帧参考同镜首帧与角色，只走选定的 Klein 图片服务', async (t) => {
  const { p, shot } = fixture({ provider: 'comfyui', model: 'flux-2-klein-4b' })
  const calls = mockImages(t)
  const first = await drawStoryFrame(p, 1, shot, 'first', signal, false, '保留栏杆')
  assert.equal(first, image('result'))
  assert.equal(shot.firstFrame, undefined)
  await drawStoryFrame(p, 1, { ...shot, firstFrame: first }, 'key', signal, false, '保留栏杆')
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.provider, 'comfyui')
    assert.equal(call.model, 'flux-2-klein-4b')
    assert.equal(call.ratio, p.ratio)
    for (const text of [
      '小夏',
      '黄衣造型',
      '木栏杆',
      '保留栏杆',
      p.style.prompt,
      shot.description,
      shot.camera,
    ]) {
      assert.ok(call.prompt.includes(text), text)
    }
    assert.doesNotMatch(call.prompt, /阿明|蓝裙|data:image|其他剧本情节|未启用记忆/)
  }
  assert.deepEqual(
    calls[0].refs.map((r) => r.data),
    [image('lead'), image('scene')],
  )
  assert.deepEqual(
    calls[1].refs.map((r) => r.data),
    [first, image('lead')],
  )
  assert.match(calls[0].prompt, /电影剧情首帧/)
  assert.match(calls[1].prompt, /关键瞬间/)
  assert.match(calls[1].prompt, /图1为本镜首帧/)
  assert.doesNotMatch(calls[1].prompt, /起始景别|电影剧情首帧/)
})

test('自定义图片 API 默认只发送文字，开启参考图才附带首帧，项目模型与密钥无法覆盖服务配置', async (t) => {
  const { p, shot } = fixture({ provider: 'custom', model: 'override', resolution: '4K' })
  Object.assign(p.mediaAgents!.image, { url: 'https://unwanted.example', key: 'mock-secret' })
  const calls = mockImages(t)
  shot.firstFrame = image('first')
  shot.videoPrompt = '仰拍，黄衣女孩挥手'
  await drawStoryFrame(p, 1, shot, 'key', signal, false)
  await drawStoryFrame(p, 1, shot, 'key', signal, true)
  assert.deepEqual(calls[0], { provider: 'custom', ratio: p.ratio, prompt: calls[0].prompt, refs: [] })
  assert.match(calls[0].prompt, /仰拍/)
  assert.doesNotMatch(calls[0].prompt, /图[12]|平视中景|抬起右手/)
  assert.deepEqual(
    calls[1].refs.map((r) => r.data),
    [image('first'), image('lead')],
  )
  assert.doesNotMatch(JSON.stringify(calls), /mock-secret|unwanted|override/)
})

test('Z-Image 始终纯文字，过期参考图和空镜中的角色不会作为附件发送', async (t) => {
  const { p, shot } = fixture({ provider: 'comfyui', model: 'z-image-turbo' })
  const calls = mockImages(t)
  shot.firstFrame = image('manual')
  await drawStoryFrame(p, 1, shot, 'key', signal, true)
  assert.deepEqual(calls[0].refs, [])
  assert.match(calls[0].prompt, /黄衣造型/)
  p.assets[2].imageOutdated = true
  p.mediaAgents!.image = { provider: 'codex' }
  await drawStoryFrame(p, 1, shot, 'first', signal, false)
  assert.deepEqual(
    calls[1].refs.map((r) => r.data),
    [image('scene'), image('style')],
  )
  p.assets[2].imageOutdated = false
  shot.dialogue = ''
  shot.description = '水面映着余晖'
  await drawStoryFrame(p, 1, shot, 'first', signal, false, '空镜')
  assert.deepEqual(
    calls[2].refs.map((r) => r.data),
    [image('scene'), image('style')],
  )
  assert.doesNotMatch(calls[2].prompt, /黄衣|小夏/)
})

test('Codex、Antigravity、Gemini 支持参考图与明确换装，沿用所选图片模型和分辨率', async (t) => {
  const calls = mockImages(t)
  for (const agent of [
    { provider: 'codex' },
    { provider: 'antigravity' },
    { provider: 'gemini', model: 'gemini-3.1-flash-image', resolution: '2K' },
  ] as const) {
    const { p, shot } = fixture(agent)
    await drawStoryFrame(p, 1, shot, 'first', signal, false, '改穿蓝裙')
    const call = calls.at(-1)!
    assert.equal(call.provider, agent.provider)
    assert.deepEqual(
      call.refs.map((r) => r.data),
      [image('old'), image('scene')],
    )
    assert.doesNotMatch(call.prompt, /黄衣/)
    if (agent.provider === 'gemini') {
      assert.equal(call.model, agent.model)
      assert.equal(call.resolution, agent.resolution)
    }
  }
})

test('离线预演、错误的服务、取消或非图片响应均不会覆盖已有首帧', async (t) => {
  const { p, shot } = fixture({ provider: 'demo' })
  const abort = new AbortController()
  const calls = mockImages(t, () => {
    if (calls.length === 2) abort.abort()
    return calls.length === 1 ? 'data:video/mp4;base64,AAAA' : image('late')
  })
  shot.firstFrame = image('manual')
  await assert.rejects(drawStoryFrame(p, 1, shot, 'first', signal, true), /离线预演/)
  p.mediaAgents!.image = { provider: 'customVideo' }
  await assert.rejects(drawStoryFrame(p, 1, shot, 'first', signal, true), /不支持图片生成/)
  p.mediaAgents!.image = { provider: 'comfyui', model: 'wan2.2-ti2v-5b' }
  await assert.rejects(drawStoryFrame(p, 1, shot, 'first', signal, true), /图片模型/)
  p.mediaAgents!.image = { provider: 'gemini', model: 'gemini-omni-1.2-flash' }
  await assert.rejects(drawStoryFrame(p, 1, shot, 'first', signal, true), /图片模型/)
  p.mediaAgents!.image = { provider: 'custom' }
  await assert.rejects(drawStoryFrame(p, 1, shot, 'key', AbortSignal.abort(), true), { name: 'AbortError' })
  assert.equal(calls.length, 0)
  await assert.rejects(drawStoryFrame(p, 1, shot, 'first', signal, true), /分镜图片/)
  await assert.rejects(drawStoryFrame(p, 1, shot, 'first', abort.signal, true), { name: 'AbortError' })
  assert.equal(calls.length, 2)
  assert.equal(shot.firstFrame, image('manual'))
})
