import assert from 'node:assert/strict'
import test from 'node:test'
import type { CustomVideoSettings } from '../src/customVideo.ts'
import { buildVideoRequest, parseVideoTask, submittedId, videoTaskUrl } from './video-protocol.ts'

const evo: CustomVideoSettings = {
  protocol: 'evolink',
  model: 'custom/text-video',
  url: 'https://example.test/gateway/v1',
  resolution: '720p',
  mode: 'text',
  audio: false,
}
const ark: CustomVideoSettings = {
  ...evo,
  protocol: 'ark',
  url: 'https://example.test/tenant/api/v3',
  model: 'custom-endpoint',
}
const prompt = '晨光照进书店，镜头缓慢推进。'
const frameUrl = 'https://cdn.example.test/frame.png?signature=abc%2F123'
const frameData = 'data:image/png;base64,' + btoa('first frame')
const output = 'https://media.example.test/result.mp4?sig=abc%2F123'

test('EvoLink 提交使用已有版本路径，文生视频不带图，图生视频只带上传后的首帧链接', () => {
  const text = buildVideoRequest(evo, prompt, '9:16', 3, frameData)
  assert.equal(text.url, evo.url + '/videos/generations')
  assert.deepEqual(text.body, {
    model: evo.model,
    prompt,
    quality: '720p',
    duration: 4,
    aspect_ratio: '9:16',
    generate_audio: false,
  })
  const image = { ...evo, mode: 'image', audio: true, resolution: '4k', uploadPath: '/upload' } as const
  const request = buildVideoRequest(image, prompt, '21:9', 15, frameUrl)
  assert.equal(request.url, text.url)
  assert.deepEqual(request.body, {
    model: image.model,
    prompt,
    quality: '4k',
    duration: 15,
    aspect_ratio: '21:9',
    generate_audio: true,
    image_urls: [frameUrl],
  })
  for (const frame of [
    undefined,
    '',
    frameData,
    'http://cdn.example.test/frame.png',
    'https://user:pass@cdn.example.test/frame.png',
  ]) {
    assert.throws(() => buildVideoRequest(image, prompt, '1:1', 4, frame), /首帧/)
  }
})

test('方舟文生视频按项目画幅，首帧模式以 first_frame 和 adaptive 保留输入比例', () => {
  const text = buildVideoRequest(ark, prompt, '4:3', 8, frameUrl)
  assert.equal(text.url, ark.url + '/contents/generations/tasks')
  assert.deepEqual(text.body, {
    model: ark.model,
    content: [{ type: 'text', text: prompt }],
    resolution: '720p',
    duration: 8,
    generate_audio: false,
    ratio: '4:3',
  })
  const image = { ...ark, mode: 'image', audio: true, resolution: '4k' } as const
  for (const format of ['png', 'jpeg', 'webp']) {
    const url = frameData.replace('/png', '/' + format)
    const request = buildVideoRequest(image, prompt, '3:4', 3, url)
    assert.equal(request.url, text.url)
    assert.deepEqual(request.body, {
      model: ark.model,
      duration: 4,
      resolution: '4k',
      generate_audio: true,
      ratio: 'adaptive',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url }, role: 'first_frame' },
      ],
    })
  }
  for (const frame of [undefined, '', frameUrl, 'data:image/png;base64,', 'data:video/mp4;base64,AAAA']) {
    assert.throws(() => buildVideoRequest(image, prompt, '9:16', 5, frame), /首帧/)
  }
})

test('两个接口均保留 4 至 15 秒的整数时长，拒绝非法秒数和画幅', () => {
  for (const settings of [evo, ark]) {
    for (let seconds = 4; seconds <= 15; seconds++)
      assert.equal(buildVideoRequest(settings, prompt, '16:9', seconds).body.duration, seconds)
    for (const seconds of [-1, 0, 2, 3.5, 16, Infinity, NaN])
      assert.throws(() => buildVideoRequest(settings, prompt, '16:9', seconds), /时长/)
    assert.throws(() => buildVideoRequest(settings, prompt, 'invalid', 5), /画幅/)
  }
})

test('提交和查询都只接受由安全字符组成的单段任务编号', () => {
  const evoId = submittedId({ id: 'task-unified-123_456', status: 'pending' })
  const arkId = submittedId({ id: 'cgt-123456-abc' })
  assert.equal(videoTaskUrl(evo, evoId), evo.url + '/tasks/task-unified-123_456')
  assert.equal(videoTaskUrl(ark, arkId), ark.url + '/contents/generations/tasks/cgt-123456-abc')
  for (const id of ['', '..', 'job/1', 'job%2F1', 'job#x', 'job?secret', 'x\\y', 'x\n', 'A'.repeat(300)]) {
    assert.throws(() => submittedId({ id }), /任务编号/)
    assert.throws(() => videoTaskUrl(ark, id), /任务编号/)
    assert.throws(() => videoTaskUrl(evo, id), /任务编号/)
  }
  for (const invalid of [null, {}, { id: 12 }, { id: ['x'] }, { task_id: 'unrecognized' }])
    assert.throws(() => submittedId(invalid), /任务编号/)
  assert.throws(() => submittedId({ error: 'private', id: evoId }), /未确认提交/)
})

test('两个服务各自只读取文档指定的状态与视频地址，忽略封面和尾帧', () => {
  for (const status of ['pending', 'processing'])
    assert.deepEqual(parseVideoTask(evo, { status }), { state: 'pending' })
  for (const status of ['queued', 'running'])
    assert.deepEqual(parseVideoTask(ark, { status }), { state: 'pending' })
  const expected = { state: 'completed', url: output }
  assert.deepEqual(parseVideoTask(evo, { status: 'completed', results: [output, frameUrl] }), expected)
  assert.deepEqual(
    parseVideoTask(ark, {
      status: 'succeeded',
      content: { video_url: output, last_frame_url: frameUrl },
    }),
    expected,
  )
  for (const settings of [evo, ark]) {
    for (const status of ['failed', 'cancelled', 'canceled'])
      assert.deepEqual(parseVideoTask(settings, { status, error: { message: 'private' } }), {
        state: 'failed',
      })
  }
})

test('查询错误、未知状态、协议错配和缺失地址不被误判为任务失败，错误文本不回显服务内容', () => {
  for (const settings of [ark, evo]) {
    for (const input of [
      null,
      {},
      { status: 'private' },
      { status: 'expired' },
      { error: { message: 'private' } },
      { status: 'running', error: { message: 'private' } },
      { status: 'completed', content: { video_url: output } },
      { status: 'succeeded', results: [output] },
      { status: 'completed', results: ['file:///private'] },
      { status: 'succeeded', content: { video_url: 'private' } },
    ]) {
      assert.throws(
        () => parseVideoTask(settings, input),
        (error: Error) => error.message.includes('视频任务') && !error.message.includes('private'),
      )
    }
  }
})
