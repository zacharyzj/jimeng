import assert from 'node:assert/strict'
import test from 'node:test'
import { imageSettings, blankImageSettings } from '../src/customImage.ts'
import { customImageStatus, updateImageConfig, type CustomImageConfig } from './custom-image.ts'
import { checkedMedia } from './media.ts'

const gateway = { ...blankImageSettings, protocol: 'gateway' as const, url: 'https://images.example.test/v1' }
const customImage = { ...gateway, model: 'my-image-v2' }
const base: CustomImageConfig = { customImage, customImageKey: 'test-only' }

test('自定义图片配置只保存公开字段，切换地址和协议不能带走已有密钥', () => {
  const config = updateImageConfig(base, {
    customImage: {
      ...customImage,
      url: 'https://IMAGES.example.test/v1/images/generations/',
      model: 'org/example',
      apiKey: 'invalid',
    },
  })
  assert.equal(config.customImageKey, base.customImageKey)
  assert.equal(config.customImage?.url, customImage.url)
  assert.deepEqual(customImageStatus(config).settings, { ...customImage, model: 'org/example' })
  assert.ok(!JSON.stringify(customImageStatus(config)).includes(base.customImageKey!))
  for (const patch of [
    { protocol: 'images' },
    { url: 'https://service.example/v1' },
    { url: 'https://images.example.test/other/v1' },
    { noKey: true },
  ]) {
    const changed = updateImageConfig(base, { customImage: { ...customImage, ...patch } })
    assert.equal(changed.customImageKey, undefined)
    assert.equal(customImageStatus(changed).ready, 'noKey' in patch)
  }
  assert.deepEqual(updateImageConfig(base, { customImage: null }), {})
  assert.equal(updateImageConfig(base, { customImage, customImageKey: '' }).customImageKey, undefined)
  assert.throws(() => updateImageConfig(base, { customImage, customImageKey: 'aa\nbb' }))
  assert.throws(() => updateImageConfig(base, { customImageKey: 'abc' }))
  assert.throws(() => updateImageConfig(base, { customImage: gateway }))
  assert.equal(updateImageConfig(base, { customImage: gateway }, true).customImage?.model, '')
})

test('支持完整同步接口和基础地址，修剪后再次加载保持一致', () => {
  for (const [protocol, route] of [
    ['images', 'images/generations'],
    ['gateway', 'images/generations'],
    ['chat', 'chat/completions'],
    ['gemini', 'models/example:generateContent'],
  ]) {
    for (const prefix of [
      'http://127.0.0.1:8901',
      'https://example.test/tenant/v2',
      'https://images.example.test/api/v1',
    ]) {
      const saved = imageSettings({
        ...blankImageSettings,
        protocol,
        model: 'test',
        url: prefix + '/' + route,
      })
      assert.equal(saved.url, prefix)
      assert.deepEqual(imageSettings(saved), saved)
    }
  }
  for (const url of [
    'https://a.example/v1/images/generations/async',
    'https://a.example/v1?key=abc',
    'https://user:pass@a.example',
    'http://a.example/v1',
    'https://a.example/chat/completions',
  ]) {
    assert.throws(() => imageSettings({ ...customImage, url }))
  }
  for (const patch of [
    { model: '../foo' },
    { protocol: 'invalid' },
    { references: 1 },
    { resolution: '64K' },
    { resolution: '2K' },
    { resolutionField: 'quality' },
    { resolutionField: 'size', size: 'ratio', resolution: '2K' },
    { resolutionField: 'model', resolution: '1K' },
    { referenceField: 'prompt' },
    { omitCount: 'yes' },
    { disableWatermark: 'false' },
  ])
    assert.throws(() => imageSettings({ ...customImage, ...patch }))
})

test('自定义图像服务不用于视频，项目不能覆盖模型或分辨率', () => {
  assert.equal(checkedMedia('image', { provider: 'custom' }).provider, 'custom')
  assert.throws(() => checkedMedia('video', { provider: 'custom' }))
  assert.throws(() => checkedMedia('image', { provider: 'custom', model: 'x' }))
  assert.throws(() => checkedMedia('image', { provider: 'custom', resolution: '4K' }))
})
