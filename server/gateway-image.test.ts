import assert from 'node:assert/strict'
import test from 'node:test'
import type { CustomImageSettings } from '../src/customImage.ts'
import { gatewayImage } from './gateway-image.ts'

const settings: CustomImageSettings = {
  url: 'https://api.example.test/gateway/v1',
  protocol: 'gateway',
  model: 'custom/illustration',
  size: 'ratio',
  references: true,
}
const prompt = '山间的石桥'
const key = 'test-key-only'
const refs = [
  { mime_type: 'image/png', data: btoa('style') },
  { mime_type: 'image/jpeg', data: btoa('costume') },
]
const output = 'https://cdn.example.test/session/out.png'
const generated = { data: [{ url: output }] }

test('图片网关按顺序上传二进制参考图，默认用 image_urls 提交一次同步生图', async () => {
  const urls = ['https://cdn.example.test/1.png?sig=a%2Fb', 'https://cdn.example.test/2.jpg']
  let calls = 0
  let uploading = false
  const result = await gatewayImage(settings, key, prompt, '9:16', refs, async (url, init) => {
    assert.ok(!uploading)
    const i = calls++
    assert.equal(init.method, 'POST')
    const headers = new Headers(init.headers)
    assert.equal(headers.get('Authorization'), 'Bearer ' + key)
    if (i < refs.length) {
      assert.equal(url, settings.url + '/images/references')
      assert.equal(headers.get('Content-Type'), refs[i].mime_type)
      assert.deepEqual(init.body, Buffer.from(refs[i].data, 'base64'))
      uploading = true
      await Promise.resolve()
      uploading = false
      return { url: urls[i] }
    }
    assert.equal(url, settings.url + '/images/generations')
    assert.equal(headers.get('Content-Type'), 'application/json')
    const body = JSON.parse(String(init.body))
    assert.match(body.prompt, /山间的石桥.*\n.*9:16/)
    assert.deepEqual(body, {
      model: settings.model,
      prompt: body.prompt,
      stream: false,
      n: 1,
      size: '9:16',
      image_urls: urls,
    })
    return generated
  })
  assert.equal(calls, 3)
  assert.equal(result, output)
})

test('同一个模型也可手动改用 image 数组、size 分辨率、关闭水印并省略数量', async () => {
  const ref = { mime_type: 'image/webp', data: btoa('portrait') }
  const address = 'https://cdn.example.test/portrait.webp'
  const result = await gatewayImage(
    {
      ...settings,
      size: 'auto',
      referenceField: 'image',
      resolutionField: 'size',
      resolution: '2K',
      disableWatermark: true,
      omitCount: true,
    },
    '',
    prompt,
    '3:4',
    [ref],
    async (url, init) => {
      const headers = new Headers(init.headers)
      assert.ok(!headers.has('Authorization'))
      if (url === settings.url + '/images/references') {
        assert.equal(headers.get('Content-Type'), 'image/webp')
        assert.deepEqual(init.body, Buffer.from('portrait'))
        return { url: address }
      }
      assert.equal(url, settings.url + '/images/generations')
      const body = JSON.parse(String(init.body))
      assert.deepEqual(body, {
        model: settings.model,
        prompt: body.prompt,
        stream: false,
        image: [address],
        size: '2K',
        watermark: false,
      })
      return { data: [{ b64_json: btoa('output') }] }
    },
  )
  assert.equal(result, btoa('output'))
})

test('画幅、分辨率字段、数量和水印均按手填设置生效，关闭参考图时不上传', async () => {
  for (const [fields, extra] of [
    [{}, { n: 1 }],
    [{ resolution: '4K' }, { n: 1 }],
    [{ resolutionField: 'resolution' }, { n: 1 }],
    [{ omitCount: true }, {}],
    [{ disableWatermark: true }, { n: 1, watermark: false }],
    [
      { resolutionField: 'quality', resolution: '2K' },
      { n: 1, quality: '2K' },
    ],
    [
      { size: 'ratio', resolutionField: 'resolution', resolution: '4K' },
      { n: 1, size: '16:9', resolution: '4K' },
    ],
    [
      { size: 'ratio', resolutionField: 'quality', resolution: '1K' },
      { n: 1, size: '16:9', quality: '1K' },
    ],
  ] as const) {
    const options: CustomImageSettings = {
      ...settings,
      size: 'auto',
      references: false,
      noKey: true,
      ...fields,
    }
    let calls = 0
    await gatewayImage(options, key, prompt, '16:9', refs, async (url, init) => {
      calls++
      assert.equal(url, settings.url + '/images/generations')
      assert.ok(!new Headers(init.headers).has('Authorization'))
      const body = JSON.parse(String(init.body))
      assert.match(body.prompt, /16:9/)
      assert.deepEqual(body, { model: settings.model, prompt: body.prompt, stream: false, ...extra })
      return generated
    })
    assert.equal(calls, 1)
  }
})

test('图片网关拒绝非 HTTPS、内嵌密钥、嵌套或异常的上传回包，不继续上传或生图', async () => {
  for (const reply of [
    null,
    { data: [{ url: output }] },
    { url: 'http://cdn.example.test/photo.png' },
    { url: 'https://user:password@cdn.example.test/photo.png' },
    { url: 'https://cdn.example.test/photo.png?model=' + key },
    { url: 'https://cdn.example.test/photo.png?model=%74est-key-only' },
    { url: 'https://cdn.example.test/photo.png', error: key },
    { url: 'https://' },
  ]) {
    let calls = 0
    await assert.rejects(
      gatewayImage(settings, key, prompt, '9:16', refs, async () => {
        calls++
        return reply
      }),
      (error: Error) => /参考图地址/.test(error.message) && !error.message.includes(key),
    )
    assert.equal(calls, 1)
  }
})

test('图片网关提前拒绝无效参考图，异步任务号不触发额外查询', async () => {
  let calls = 0
  const request = async () => {
    calls++
    return { task_id: 'pending' }
  }
  for (const bad of [
    { mime_type: 'video/mp4', data: 'AAAA' },
    { mime_type: 'image/jpeg', data: '??' },
  ]) {
    await assert.rejects(gatewayImage(settings, key, prompt, '1:1', [refs[0], bad], request), /参考图/)
  }
  assert.equal(calls, 0)
  await assert.rejects(gatewayImage(settings, key, prompt, '1:1', [], request), /未返回/)
  assert.equal(calls, 1)
})
