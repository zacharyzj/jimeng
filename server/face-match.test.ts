import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { componentRoot } from './component-root.ts'
import { frameInspectorReady, matchFaces } from './face-match.ts'

const signal = new AbortController().signal
const input = { frame: 'data:image/jpeg;base64,/9j/', names: [], cast: [], references: [], description: '' }
const worker = join(componentRoot, 'scripts', 'face_match.py')
const muse = join('.local', 'musetalk')
const keep = join('.local', 'keep')
const face = { x: 0.241, y: 0.451, width: 0.05 }

function runtime(t: TestContext, missing: string[], exit = 0, inspection?: unknown) {
  const checked: string[] = []
  const runs: { python: string; args: string[] }[] = []
  t.mock.method(fs, 'realpathSync', (file: string) => {
    checked.push(file)
    if (missing.some((part) => file.includes(part))) throw Error('missing')
    return file
  })
  t.mock.method(
    childProcess,
    'spawn',
    (python: string, args: string[], options: childProcess.SpawnOptions) => {
      runs.push({ python, args })
      assert.equal(options.env?.CUDA_VISIBLE_DEVICES, '')
      assert.equal(options.env?.OPENCV_OPENCL_RUNTIME, 'disabled')
      assert.equal(options.windowsHide, true)
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
      child.stdin.once('data', (buffer: Buffer) => {
        assert.deepEqual(
          JSON.parse(buffer.toString()),
          inspection ? { frame: '/9j/', inspectFrame: true } : { frame: '/9j/', references: [] },
        )
        child.stdout.end(JSON.stringify(inspection ?? { faces: [face], distances: [] }))
        queueMicrotask(() => child.emit('close', exit))
      })
      return child
    },
  )
  return { checked, runs }
}

test('本机检测优先沿用 MuseTalk，两个环境均存在时不会探测 KEEP', async (t) => {
  const { checked, runs } = runtime(t, [])
  assert.equal(frameInspectorReady(), true)
  const result = await matchFaces(input, signal)
  assert.deepEqual(result.faces, [face])
  assert.deepEqual(runs, [
    { python: join(componentRoot, muse, 'venv', 'Scripts', 'python.exe'), args: ['-I', '-B', worker] },
  ])
  assert.ok(!checked.some((p) => p.includes(keep)))
})

for (const missing of [muse, join(muse, 'models')]) {
  test('缺少 ' + missing + ' 时仅调用便携版 CPU YuNet，不要求修脸权重或启动 GPU', async (t) => {
    const { checked, runs } = runtime(t, [missing])
    assert.equal(frameInspectorReady(), true)
    const result = await matchFaces(input, signal)
    assert.deepEqual(result.faces, [face])
    assert.deepEqual(runs, [
      {
        python: join(componentRoot, '.local', 'ComfyUI_windows_portable', 'python_embeded', 'python.exe'),
        args: ['-s', '-B', worker, '--keep-detector'],
      },
    ])
    assert.ok(checked.some((p) => p.endsWith(join(keep, 'site', 'cv2.pyd'))))
    assert.ok(checked.some((p) => p.endsWith(join(keep, 'models', 'face_detection_yunet_2023mar.onnx'))))
    assert.ok(!checked.some((p) => p.endsWith('.pth')))
  })
}

test('便携检测组件不完整时不启动程序，取消优先于运行时选择', async (t) => {
  const { runs, checked } = runtime(t, [muse, 'cv2.pyd'])
  await assert.rejects(matchFaces(input, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(checked.length, 0)
  assert.equal(frameInspectorReady(), false)
  await assert.rejects(matchFaces(input, signal), /local:sync.*local:keep/)
  assert.equal(runs.length, 0)
})

test('已选的检测运行时失败不再切换到另一环境重试', async (t) => {
  const { runs } = runtime(t, [], 1)
  await assert.rejects(matchFaces(input, signal), /首帧检测失败/)
  assert.equal(runs.length, 1)
})

const qualityFace = {
  x: 0.25,
  y: 0.35,
  w: 0.1,
  h: 0.07,
  confidence: 0.93,
  yaw: 15,
  pitch: 2,
  roll: 3,
  light: 120,
  contrast: 32,
}
const quality = {
  width: 720,
  height: 1280,
  faces: [qualityFace, { ...qualityFace, x: 0.75 }],
  similar: [{ a: 0, b: 1, score: 0.94 }],
}
const inspect = { frame: input.frame, inspectFrame: true }

test('首帧质检只处理本帧，忽略口型定位资料且返回白名单字段', async (t) => {
  const report = {
    ...quality,
    faces: quality.faces.map((f) => ({ ...f, privateVector: [1, 2] })),
    names: ['不回传'],
  }
  const { runs } = runtime(t, [muse], 0, report)
  const result = await matchFaces(
    { ...inspect, cast: ['未知角色'], description: '测试', references: [input.frame] },
    signal,
  )
  assert.deepEqual(result, quality)
  await assert.rejects(matchFaces({ ...inspect, frame: 'https://example.invalid/frame.jpg' }, signal), /JPEG/)
  assert.equal(runs.length, 1)
})

test('首帧质检接受空镜返回，不把空结果视为组件异常', async (t) => {
  const empty = { ...quality, faces: [], similar: [] }
  runtime(t, [], 0, empty)
  assert.deepEqual(await matchFaces(inspect, signal), empty)
})

test('首帧质检拒绝异常的宽高、坐标、角度、相似度或越界索引', async (t) => {
  const invalid = { ...quality }
  runtime(t, [], 0, invalid)
  for (const change of [
    { height: 1500 },
    { faces: Array(13).fill(qualityFace) },
    { faces: [qualityFace, { ...qualityFace, x: 2 }] },
    { faces: [qualityFace, { ...qualityFace, pitch: -4 }] },
    { similar: [{ a: 0, b: 2, score: 1 }] },
    { similar: [{ a: 0, b: 1, score: 1.1 }] },
  ]) {
    Object.assign(invalid, quality, change)
    await assert.rejects(matchFaces(inspect, signal), /首帧检测失败/)
  }
})
