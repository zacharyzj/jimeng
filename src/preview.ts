import { dialogueEdges, smoothAmbience, vocalLevel } from './cutSound.ts'
import { deliveryFor } from './performance.ts'
import type { Asset, Episode, Project, Shot } from './types.ts'
import { assetsForShot } from './skills.ts'
import { exportProfile, playable, startAt } from './sound.ts'
import { planAmbience } from './ambience.ts'
import { clipDuration, cueAt, drawSubtitle, subtitleCues } from './subtitles.ts'

type Brush = CanvasRenderingContext2D

function stage(ratio: string, size: number) {
  const [x, y] = ratio.split(':').map(Number)
  const canvas = document.createElement('canvas')
  canvas.width = 2 * Math.round((size * x) / Math.max(x, y) / 2)
  canvas.height = 2 * Math.round((size * y) / Math.max(x, y) / 2)
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('无法创建预演画布')
  return ctx
}

function hash(text: string) {
  let n = 0
  for (const ch of text) n = (n * 31 + ch.charCodeAt(0)) >>> 0
  return n
}

async function image(url: string) {
  const im = new Image()
  im.src = url
  await im.decode()
  return im
}

function cover(ctx: Brush, im: HTMLImageElement, zoom = 1, pan = 0) {
  const { width: w, height: h } = ctx.canvas
  const scale = Math.max(w / im.width, h / im.height) * zoom
  const x = (w - im.width * scale) / 2
  ctx.drawImage(im, x + pan * x, (h - im.height * scale) / 2, im.width * scale, im.height * scale)
}

function outfit(a: Asset) {
  const text = a.variant + a.description
  const color = Object.entries({
    红: '#a7413b',
    蓝: '#315787',
    白: '#e0dcce',
    黑: '#292b31',
    绿: '#366457',
    黄: '#ca9042',
    灰: '#697078',
  }).find(([name]) => text.includes(name))?.[1]
  return color || `hsl(${hash(a.name + a.variant) % 360} 30% 35%)`
}

// Local model sheets are drawn from the same proportions in every view.
function person(
  c: Brush,
  a: Asset,
  x: number,
  y: number,
  size: number,
  view: 'front' | 'side' | 'back',
  head = true,
) {
  const seed = hash(a.name)
  const longHair = /长发|马尾|及肩|披肩|女士|少女|女孩/.test(a.description)
  const side = view === 'side'
  const back = view === 'back'
  const skin = ['#efbe9b', '#d9a883', '#f0c4a3'][seed % 3]
  const hair = ['#342f32', '#282729', '#493935'][seed % 3]
  const coat = outfit(a)
  const fill = (d: string, color: string) => {
    c.fillStyle = color
    c.fill(new Path2D(d))
  }
  c.save()
  c.translate(x, y)
  c.scale((size / 300) * (side ? 0.68 : 1), size / 300)
  const shadow = '#121a2440'
  fill('M-32 144H32L25 285H6L0 181L-8 285H-26Z', hair)
  fill('M-27 282H-7V297H-37Q-37 288-27 282 M6 282H25L36 297H6Z', '#28272c')
  fill('M-46 141L-33 142L-34 167Q-48 170-46 141 M46 141L33 142L34 167Q48 170 46 141', skin)
  fill(
    'M-13 52H13L34 61Q40 64 42 76L48 148L34 151L29 105L35 167L-35 167L-29 105L-34 151L-48 148L-42 76Q-40 64-34 61Z',
    coat,
  )
  fill('M-9 35H9L10 53L0 73L-10 53Z', skin)
  fill('M-9 37H9L10 49L-6 57L-10 53Z', '#773c3c55')
  if (!back) {
    fill('M-12 50L0 73L12 50L22 63L13 70L17 73L0 103L-17 73L-13 70L-22 63Z', shadow)
    fill('M-11 51L0 73L-10 66L-16 55ZM11 51L0 73L10 66L16 55Z', '#fff4')
    fill('M1 79L2 94H0Z M-29 126L-8 131L-9 134L-29 130Z M29 126L8 131L9 134L29 130Z', shadow)
  }
  if (/裙|袍|古装/.test(a.variant + a.description)) {
    fill('M-27 129H27L54 267H-54Z', coat)
    fill('M-28 125H28L30 137H-30Z', hair)
  }
  fill('M0 85L18 54L37 65L48 148L34 151L29 103L35 167L-8 167Z', '#121a241f')
  fill('M-29 105L-34 151L-30 74Z M29 105L34 151L30 74Z', '#121a2430')
  if (head) {
    if (side) c.scale(1.45, 1)
    if (longHair)
      fill(
        back
          ? 'M-21 16Q-22 48-32 69Q-3 84 21 76Q16 48 20 17Z'
          : 'M-21 16Q-22 48-32 78Q-16 71-14 58L-14 29ZM20 17L14 26L17 63L26 76Z',
        hair,
      )
    if (back) {
      fill('M-21 25Q-26 -3 1 0Q26 -2 21 26L15 46H-17Z', hair)
    } else {
      fill(
        'M-18 23Q-18 4 0 4Q19 4 18 24L19 23Q24 24 18 33L16 33Q14 44 3 48H-3Q-15 43-16 33L-18 33Q-24 24-20 23Z',
        skin,
      )
      fill('M10 11Q20 29 6 47Q16 41 17 33L19 25Z', '#98564755')
      if (side) fill('M17 20L23 32L17 34Z', skin)
      fill('M5 24Q9 21 14 23L10 23ZM6 26Q11 25 13 26L11 27Q9 31 7 27Z', hair)
      fill('M0 26L-2 34L3 34Z', '#a4574366')
      if (!side) {
        fill('M-5 24Q-9 21-14 23L-10 23ZM-6 26Q-11 25-13 26L-11 27Q-9 31-7 27Z', hair)
        fill('M-5 38Q-1 37 0 38Q2 37 5 38Q0 42-5 38Z', '#a8514e')
      } else {
        fill('M11 37L17 36L16 38Z', '#a8514e')
        fill('M-19 25Q-9 9 5 10L-1 26Q-8 27-6 35L-12 40L-18 34Z', hair)
      }
      fill(
        longHair
          ? 'M-19 27Q-29 3-5 0Q25-3 19 26Q9 15 4 10Q-4 21-14 21L-17 35Z'
          : 'M-19 28Q-26 7-15 5Q-12-4 4 0Q18 4 22 0Q27 9 20 16L18 25L14 14L0 18L-2 15L-15 19L-16 29Z',
        hair,
      )
      fill('M-18 16Q-17 4 4 5Q-7 6-18 16Z', '#fff2')
    }
  }
  c.restore()
}

function caption(c: Brush, text: string, x: number, y: number, size: number, color = '#fff') {
  c.fillStyle = color
  c.font = `600 ${size}px "Microsoft YaHei", sans-serif`
  c.fillText(text, x, y, c.canvas.width * 0.88)
}

export async function previewImage(p: Project, asset: Asset): Promise<string> {
  const isScene = asset.kind === 'scene'
  const single = asset.kind === 'character' && p.portrait.includes('单人')
  const c = stage(isScene ? p.ratio : single ? '3:4' : '16:9', 960)
  const { width: w, height: h } = c.canvas
  const seed = hash(asset.name + asset.variant)
  c.fillStyle = '#e7e6df'
  c.fillRect(0, 0, w, h)
  if (isScene) {
    cover(c, await image(p.style.image), 1.05 + (seed % 6) / 12, (seed % 3) - 1)
    c.fillStyle = `hsla(${seed % 360}, 40%, 28%, .16)`
    c.fillRect(0, 0, w, h)
    c.fillStyle = '#0c10178c'
    c.fillRect(0, h - 70, w, 70)
  } else if (asset.kind === 'character') {
    if (single) {
      person(c, asset, w / 2, 24, h - 100, 'front')
    } else {
      c.save()
      c.beginPath()
      c.rect(0, 0, w * 0.36, h - 70)
      c.clip()
      c.fillStyle = '#d2d1ca'
      c.fillRect(0, 0, w, h)
      person(c, asset, w * 0.18, 68, h * 2.85, 'front')
      c.restore()
      const views = ['front', 'side', 'back'] as const
      views.forEach((v, i) =>
        person(c, asset, w * (0.47 + 0.21 * i), 38, h - 128, v, !p.portrait.includes('无头')),
      )
    }
  } else {
    c.save()
    c.translate(w / 2, 226)
    c.rotate(-0.12)
    c.shadowColor = '#262a3440'
    c.shadowBlur = 20
    c.shadowOffsetY = 10
    c.fillStyle = outfit(asset)
    if (/信封|信件/.test(asset.name)) {
      c.fillRect(-205, -120, 410, 240)
      c.fillStyle = '#f1dab6'
      c.fill(new Path2D('M-205 120L0-34L205 120Z'))
      c.fillStyle = '#fff4df'
      c.fill(new Path2D('M-205-120L0 45L205-120Z'))
      c.fillStyle = '#8e362f'
      c.beginPath()
      c.arc(0, 38, 23, 0, Math.PI * 2)
      c.fill()
    } else if (/信纸|日记|纸条/.test(asset.name)) {
      c.fillStyle = '#fff4df'
      c.fillRect(-118, -148, 236, 296)
      c.shadowBlur = c.shadowOffsetY = 0
      c.fillStyle = '#988163'
      for (let i = 0; i < 9; i++) c.fillRect(-90, i * 21 - 80, i === 8 ? 90 : 180, 2)
    } else {
      c.beginPath()
      c.roundRect(-144, -144, 288, 288, 26)
      c.fill()
      c.textAlign = 'center'
      caption(c, asset.name.slice(0, 2), 0, 30, 96)
    }
    c.restore()
    c.textAlign = 'center'
    caption(c, asset.description.slice(0, 34), w / 2, 426, 22, '#48494f')
    c.textAlign = 'left'
  }
  caption(
    c,
    [asset.name, asset.variant, '本地示意'].filter(Boolean).join('  /  '),
    26,
    h - 26,
    22,
    isScene ? '#fff' : '#24252a',
  )
  return c.canvas.toDataURL('image/jpeg', 0.9)
}

export async function previewVideo(p: Project, shot: Shot, signal: AbortSignal): Promise<Blob> {
  const assets = assetsForShot(p, shot)
  const backdrop = assets.find((a) => a.kind === 'scene' && a.image)
  const bg = await image(backdrop?.image || p.style.image)
  const cast = shot.characters.slice(0, 3).map(
    (name) =>
      assets.find((a) => a.kind === 'character' && name.includes(a.name)) || {
        name,
        id: '',
        description: '',
        variant: '',
        kind: 'character' as const,
        episodes: [],
      },
  )
  const c = stage(p.ratio, 960)
  const { width: w, height: h } = c.canvas
  const size = Math.round(Math.max(w / 35, Math.min(w, h) / 21))
  const draw = (t: number) => {
    const motion = shot.camera.includes('拉') ? 1 - t : t
    cover(c, bg, 1.13 + 0.17 * motion, motion - 0.5)
    c.fillStyle = '#0710182e'
    c.fillRect(0, 0, w, h)
    const height =
      Math.min(h * (/特写|近景/.test(shot.camera) ? 1.65 : 0.83), (w * 2.3) / Math.max(cast.length, 1)) *
      (1 + 0.1 * motion)
    cast.forEach((a, i) => {
      const x = w * (0.5 + (i - (cast.length - 1) / 2) * 0.29 + 0.025 * t)
      person(c, a, x, Math.max(h * 0.16, h - height), height, 'front')
    })
    const shade = c.createLinearGradient(0, 0, 0, h)
    shade.addColorStop(0, '#070a11bb')
    shade.addColorStop(0.24, '#070a1100')
    shade.addColorStop(0.57, '#070a1100')
    shade.addColorStop(1, '#070a11e0')
    c.fillStyle = shade
    c.fillRect(0, 0, w, h)
    c.textAlign = 'left'
    caption(
      c,
      `分镜预演    /    ${shot.scene}    /    ${shot.camera}`,
      w * 0.05,
      h * 0.09,
      Math.round(size * 0.73),
    )
  }
  signal.throwIfAborted()
  const fps = 12
  const config = { codec: 'vp8', width: w, height: h, framerate: fps, bitrate: 1_200_000 }
  if (typeof VideoEncoder === 'undefined' || !(await VideoEncoder.isConfigSupported(config)).supported) {
    const result = await record(c.canvas, signal, null, async () => {
      const start = performance.now()
      do {
        signal.throwIfAborted()
        draw((performance.now() - start) / 1000 / shot.seconds)
        await new Promise((resolve) => setTimeout(resolve, 1000 / fps))
      } while (performance.now() - start < shot.seconds * 1000)
    })
    return result
  }
  const { Muxer, ArrayBufferTarget } = await import('webm-muxer')
  const target = new ArrayBufferTarget()
  const muxer = new Muxer({ target, video: { codec: 'V_VP8', width: w, height: h, frameRate: fps } })
  let failed: DOMException | undefined
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (error) => {
      failed = error
    },
  })
  try {
    encoder.configure(config)
    const count = Math.round(shot.seconds * fps)
    // WebM stores the last frame timestamp as duration. Keep an endpoint
    // frame so the native player and cut editor both see the full time.
    for (let i = 0; i <= count; i++) {
      signal.throwIfAborted()
      if (failed) throw failed
      draw(Math.min(0.99999, i / count))
      const frame = new VideoFrame(c.canvas, {
        timestamp: Math.round((i * 1e6) / fps),
        duration: Math.round(1e6 / fps),
      })
      try {
        encoder.encode(frame, { keyFrame: i % fps === 0 })
      } finally {
        frame.close()
      }
      if (encoder.encodeQueueSize > fps) await encoder.flush()
    }
    await encoder.flush()
    muxer.finalize()
    return new Blob([target.buffer], { type: 'video/webm' })
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
}

async function record(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  audio: MediaStream | null,
  render: () => Promise<void>,
  fps = 24,
) {
  if (!window.MediaRecorder || !canvas.captureStream)
    throw new Error('当前环境无法录制视频，请更新 WebView2 运行时或浏览器。')
  const stream = canvas.captureStream(fps)
  audio?.getAudioTracks().forEach((t) => stream.addTrack(t))
  const chunks: Blob[] = []
  try {
    const recorder = new MediaRecorder(stream, {
      mimeType: MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : 'video/mp4',
      videoBitsPerSecond: Math.min(
        50_000_000,
        Math.max(4_000_000, Math.round(canvas.width * canvas.height * fps * 0.15)),
      ),
    })
    const done = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve()
    })
    let failed = false
    recorder.ondataavailable = (e) => chunks.push(e.data)
    recorder.onerror = () => {
      failed = true
    }
    recorder.start()
    try {
      await render()
    } finally {
      if (recorder.state !== 'inactive') recorder.stop()
      await done
    }
    signal.throwIfAborted()
    if (failed || !chunks.some((c) => c.size)) throw new Error('录制失败，请重试')
    return new Blob(chunks, { type: recorder.mimeType })
  } finally {
    stream.getTracks().forEach((t) => t.stop())
  }
}

// Without transient activation WebView/Chromium can leave resume() pending.
// An unattended export must stay cancellable and explain how to resume it.
async function startExportAudio(audio: AudioContext, signal: AbortSignal) {
  signal.throwIfAborted()
  const gate = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  await new Promise<void>((resolve, reject) => {
    const stop = () =>
      reject(signal.aborted ? signal.reason : Error('无法启动导出音频。请在幕序窗口内点击一次，再继续任务。'))
    gate.addEventListener('abort', stop, { once: true })
    audio
      .resume()
      .then(resolve, reject)
      .finally(() => gate.removeEventListener('abort', stop))
  })
}

// Play the confirmed clips into a single canvas and audio destination, keeping
// original soundtrack and fitting mixed aspect ratios without stretching.
export async function exportCut(
  episode: Episode,
  ratio: string,
  signal: AbortSignal,
  progress: (n: number) => void,
  onlyShot?: number,
) {
  const { music, subtitles } = episode
  const first = onlyShot ?? 0
  const shots = onlyShot === undefined ? episode.shots : [episode.shots[onlyShot]]
  const { size, fps } = exportProfile(shots)
  const c = stage(ratio, size)
  const { width: w, height: h } = c.canvas
  const audio = new AudioContext()
  const mix = audio.createMediaStreamDestination()
  // Keep exactly two decoders. Loading the next video inside the cut causes a
  // black/silent boundary on slow disks. Prime it while its predecessor plays.
  const slots = Array.from({ length: 2 }, () => {
    const video = document.createElement('video')
    video.playsInline = true
    video.preload = 'auto'
    const original = audio.createGain()
    audio.createMediaElementSource(video).connect(original).connect(mix)
    return { video, original, url: '' }
  })
  const prime = (i: number) => {
    const input = shots[i] && playable(shots[i])
    if (!input) return
    const slot = slots[i % 2]
    if (slot.url) URL.revokeObjectURL(slot.url)
    slot.url = URL.createObjectURL(input)
    slot.video.src = slot.url
    slot.video.load()
  }
  let roomEnd: ReturnType<typeof smoothAmbience>
  let priorVoice: string | undefined
  let priorLevel: number | undefined
  const backing = audio.createBufferSource()
  const musicLevel = audio.createGain()
  backing.connect(musicLevel).connect(mix)
  try {
    await startExportAudio(audio, signal)
    if (music) {
      backing.buffer = await audio.decodeAudioData(await music.audio.arrayBuffer())
      backing.loop = !music.primary
      musicLevel.gain.value = music.volume
    }
    // Decode one shot ahead to avoid holding a full episode of PCM in memory.
    const prepare = (i: number) => {
      const layers: { audio: Blob; volume: number; voice?: boolean }[] = []
      const speech = shots[i]?.dubbing
      const ambience = shots[i]?.ambience
      const plan = ambience && planAmbience(episode, first + i)
      if (speech) layers.push({ audio: speech.audio, volume: 1, voice: true })
      if (ambience && ambience.volume > 0 && plan?.fingerprint === ambience.fingerprint) layers.push(ambience)
      return Promise.all(
        layers.map(async (layer) => ({
          buffer: await audio.decodeAudioData(await layer.audio.arrayBuffer()),
          volume: layer.volume,
          voice: layer.voice,
        })),
      )
        .then((prepared) => {
          const shot = shots[i]
          if (!shot) return prepared
          const same = !!shot.scene?.trim() && shot.scene === shots[i - 1]?.scene
          const dub = shot.dubbing
          const key =
            dub && !dub.dialogue?.turns?.length && dub.voice && dub.voice !== '上传对白'
              ? JSON.stringify([
                  dub.voice,
                  dub.voiceVersion,
                  dub.narration,
                  deliveryFor(shot, dub.text, dub.narration, dub.delivery, dub.deliveryNote),
                ])
              : undefined
          if (!same || !key || key !== priorVoice) priorLevel = undefined
          priorVoice = key
          if (!same || !prepared.some((l) => !l.voice)) roomEnd = undefined
          for (const item of prepared) {
            if (item.voice) {
              const loudness = vocalLevel(item.buffer, priorLevel)
              priorLevel = loudness.level
              item.volume = loudness.gain
              dialogueEdges(item.buffer, clipDuration(shot))
            } else if (plan) roomEnd = smoothAmbience(item.buffer, item.volume, roomEnd, plan)
          }
          return prepared
        })
        .catch(() => null)
    }
    prime(0)
    let prepared = await prepare(0)
    signal.throwIfAborted()
    return await record(
      c.canvas,
      signal,
      mix.stream,
      async () => {
        for (const [i, shot] of shots.entries()) {
          signal.throwIfAborted()
          const input = playable(shot)
          const cues = subtitles?.enabled ? subtitleCues(shot, subtitles) : []
          if (!input) throw new Error(`镜头 ${i + 1} 缺少视频`)
          if (!prepared) throw new Error(`镜头 ${i + 1} 的配音或环境音无法读取，请重新生成。`)
          const { video, original } = slots[i % 2]
          original.gain.value = shot.dubbing || shot.videoS2V?.speech || music?.primary ? 0 : 1
          // Pausing also rejects a pending play() if the user cancels while
          // the decoder is still starting up.
          const stop = () => video.pause()
          signal.addEventListener('abort', stop, { once: true })
          try {
            await video.play()
          } catch (error) {
            signal.throwIfAborted()
            throw error
          } finally {
            signal.removeEventListener('abort', stop)
          }
          signal.throwIfAborted()
          if (!i && backing.buffer) {
            const startOffset = startAt(episode.shots, first)
            if (backing.loop) backing.start(0, startOffset % backing.buffer.duration)
            else if (startOffset < backing.buffer.duration) backing.start(0, startOffset)
          }
          const when = audio.currentTime
          const offset = video.currentTime
          const layers = prepared.map(({ buffer, volume }) => {
            const track = audio.createBufferSource()
            track.buffer = buffer
            const gain = audio.createGain()
            gain.gain.value = volume
            track.connect(gain).connect(mix)
            track.start(when, Math.min(offset, buffer.duration))
            return track
          })
          prime(i + 1)
          const next = prepare(i + 1)
          let lastTime = -1
          let lastUpdate = performance.now()
          while (!video.ended) {
            signal.throwIfAborted()
            if (video.currentTime !== lastTime) {
              lastTime = video.currentTime
              lastUpdate = performance.now()
            }
            if (video.error) throw new Error(`镜头 ${i + 1} 无法播放`)
            if (performance.now() - lastUpdate > 60_000)
              throw new Error(`镜头 ${i + 1} 播放停滞超过 60 秒，请检查原视频后重新导出。`)
            const scale = Math.min(w / video.videoWidth, h / video.videoHeight)
            const vw = video.videoWidth * scale,
              vh = video.videoHeight * scale
            c.fillStyle = '#000'
            c.fillRect(0, 0, w, h)
            c.drawImage(video, (w - vw) / 2, (h - vh) / 2, vw, vh)
            drawSubtitle(c, cueAt(cues, video.currentTime))
            const duration = Number.isFinite(video.duration) ? video.duration : shot.seconds
            progress(Math.round(((i + Math.min(video.currentTime / duration, 1)) / shots.length) * 100))
            // Drawing at a fixed 30 Hz discarded interpolated frames before capture.
            await new Promise((resolve) => setTimeout(resolve, 1000 / Math.max(30, fps * 1.5)))
          }
          for (const track of layers) {
            track.stop()
            track.disconnect()
          }
          prepared = await next
        }
      },
      fps,
    )
  } finally {
    for (const { video, url } of slots) {
      video.pause()
      video.removeAttribute('src')
      video.load()
      if (url) URL.revokeObjectURL(url)
    }
    await audio.close()
  }
}
