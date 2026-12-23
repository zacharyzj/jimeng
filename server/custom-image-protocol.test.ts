import assert from 'node:assert/strict'
import test from 'node:test'
import type { CustomImageSettings } from '../src/customImage.ts'
import { buildImageRequest, parseImageResponse } from './custom-image-protocol.ts'

const settings: CustomImageSettings = {
  url: 'https://api.example.test/gateway/v2',
  model: 'vendor/illustration',
  protocol: 'images',
  references: true,
  size: 'ratio',
}
const refs = [
  { mime_type: 'image/png', data: btoa('style') },
  { mime_type: 'image/jpeg', data: btoa('costume') },
]
const key = 'test-key-only'
const prompt = '雨中的车站'
const image = 'data:image/png;base64,' + refs[0].data
const link = 'https://images.example.test/generated.png?file=1'
const json = (request: ReturnType<typeof buildImageRequest>) => JSON.parse(String(request.init.body))

test('Images 文生图使用已有版本路径，宽、竖、方映射通用尺寸，画幅始终写入提示词', () => {
  for (const [ratio, size] of Object.entries({
    '21:9': '1536x1024',
    '16:9': '1536x1024',
    '4:3': '1536x1024',
    '1:1': '1024x1024',
    '3:4': '1024x1536',
    '9:16': '1024x1536',
  })) {
    const result = buildImageRequest(settings, key, prompt, ratio, [])
    assert.equal(result.url, settings.url + '/images/generations')
    const headers = new Headers(result.init.headers)
    assert.equal(headers.get('Authorization'), 'Bearer ' + key)
    assert.equal(headers.get('Content-Type'), 'application/json')
    assert.equal(result.init.method, 'POST')
    const body = json(result)
    assert.equal(body.model, settings.model)
    assert.ok(body.prompt.includes(prompt) && body.prompt.includes(ratio))
    assert.equal(body.size, size)
    assert.ok(!String(result.init.body).includes(key))
  }
})

test('Images 图像编辑使用 multipart，参考图顺序、格式和原始内容完整', async () => {
  for (const images of [refs.slice(0, 1), refs]) {
    const { url, init } = buildImageRequest(settings, key, prompt, '3:4', images)
    assert.equal(url, settings.url + '/images/edits')
    assert.equal(new Headers(init.headers).has('Content-Type'), false)
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + key)
    assert.ok(init.body instanceof FormData)
    assert.equal(init.body.get('model'), settings.model)
    assert.match(String(init.body.get('prompt')), /雨中的车站.*\n.*3:4/)
    assert.equal(init.body.get('size'), '1024x1536')
    const files = init.body.getAll(images.length === 1 ? 'image' : 'image[]')
    assert.equal(files.length, images.length)
    for (const [i, file] of files.entries()) {
      assert.ok(file instanceof Blob)
      assert.equal(file.type, images[i].mime_type)
      assert.equal(await file.text(), atob(images[i].data))
    }
  }
  const auto = buildImageRequest({ ...settings, size: 'auto' }, '', prompt, '9:16', refs)
  assert.ok(auto.init.body instanceof FormData && !auto.init.body.has('size'))
  assert.throws(
    () => buildImageRequest(settings, '', prompt, '1:1', [{ mime_type: 'video/mp4', data: 'x' }]),
    /参考图/,
  )
})

test('Chat Completions 声明图片输出并发送 data URL，Gemini 生成请求使用原生字段和独立鉴权头', () => {
  const chat = buildImageRequest({ ...settings, protocol: 'chat' }, key, prompt, '9:16', refs)
  assert.equal(chat.url, settings.url + '/chat/completions')
  assert.equal(new Headers(chat.init.headers).get('Authorization'), 'Bearer ' + key)
  const body = json(chat)
  assert.equal(body.model, settings.model)
  assert.ok(body.modalities.includes('image'))
  assert.deepEqual(body.image_config, { aspect_ratio: '9:16' })
  assert.equal(body.messages[0].content[1].image_url.url, image)
  assert.equal(body.messages[0].content[2].image_url.url, 'data:image/jpeg;base64,' + refs[1].data)
  const gemini = buildImageRequest(
    { ...settings, protocol: 'gemini', model: 'models/creative' },
    key,
    prompt,
    '3:4',
    refs,
  )
  assert.equal(gemini.url, settings.url + '/models/creative:generateContent')
  const headers = new Headers(gemini.init.headers)
  assert.equal(headers.get('x-goog-api-key'), key)
  assert.ok(!headers.has('Authorization') && !String(gemini.init.body).includes(key))
  const generation = json(gemini)
  assert.ok(generation.generationConfig.responseModalities.includes('IMAGE'))
  assert.deepEqual(generation.generationConfig.imageConfig, { aspectRatio: '3:4' })
  assert.deepEqual(generation.contents[0].parts[1], {
    inlineData: { mimeType: 'image/png', data: refs[0].data },
  })
})

test('三种接口都遵守关闭参考图、自动尺寸和匿名设置', () => {
  for (const protocol of ['images', 'chat', 'gemini'] as const) {
    for (const noKey of [true, false]) {
      const result = buildImageRequest(
        { ...settings, protocol, noKey, references: false, size: 'auto' },
        noKey ? key : '',
        prompt,
        '21:9',
        refs,
      )
      const headers = new Headers(result.init.headers)
      assert.ok(!headers.has('Authorization') && !headers.has('x-goog-api-key'))
      const body = String(result.init.body)
      assert.match(body, /21:9/)
      assert.doesNotMatch(body, /"size"|imageConfig|image_config|inlineData|image_url/)
      assert.ok(!refs.some((r) => body.includes(r.data)))
      if (protocol === 'images') assert.ok(result.url.endsWith('/images/generations'))
    }
  }
})

test('回图提取覆盖 Images、Chat 图片字段和 Markdown、Gemini 多段回复并忽略思考图片', () => {
  assert.equal(parseImageResponse('images', { data: [{ b64_json: refs[0].data }] }), refs[0].data)
  assert.equal(parseImageResponse('images', { data: [{ url: link }] }), link)
  const chat = (message: unknown) => parseImageResponse('chat', { choices: [{ message }] })
  assert.equal(chat({ images: [{ image_url: { url: image } }] }), image)
  assert.equal(chat({ content: [{ type: 'image_url', image_url: { url: link } }] }), link)
  assert.equal(chat({ content: '已完成。![图片](' + image + ')' }), image)
  assert.equal(chat({ content: [{ type: 'text', text: '![](' + link + ')' }] }), link)
  for (const part of [
    { inlineData: { mimeType: 'image/png', data: refs[0].data } },
    { inline_data: refs[0] },
  ]) {
    const parts = [{ thought: true, inline_data: refs[1] }, { text: '完成' }, part]
    assert.equal(parseImageResponse('gemini', { candidates: [{ content: { parts } }] }), image)
  }
})

test('回图异常不公开原始回复，不从说明、常规链接、工具或非图片段提取下载地址', () => {
  for (const protocol of ['images', 'chat', 'gemini'] as const) {
    assert.throws(
      () => parseImageResponse(protocol, { error: { message: key } }),
      (err: Error) => !err.message.includes(key),
    )
    assert.throws(() => parseImageResponse(protocol, null), /未返回/)
  }
  for (const content of [
    '参考网址 ' + link,
    '[帮助](' + link + ')',
    '![](file:///bad.png)',
    [{ type: 'link', url: link }],
  ]) {
    assert.throws(() => parseImageResponse('chat', { choices: [{ message: { content } }] }), /未返回/)
  }
  const parts = [{ inlineData: { mimeType: 'audio/wav', data: refs[0].data } }]
  assert.throws(() => parseImageResponse('gemini', { candidates: [{ content: { parts } }] }), /未返回/)
})
