import type { Project, Shot } from './types.ts'

export function isPreview(shot: Shot): boolean {
  return !!shot.video && shot.videoSource === 'demo'
}

// Mirror the old preview canvas's even dimensions, not the export canvas or Wan output.
function dimensions(ratio: string) {
  const [x, y] = ratio.split(':').map(Number)
  const side = (n: number) => {
    const pixels = 2 * Math.round((480 * n) / Math.max(x, y))
    return String.fromCharCode(pixels >> 8, pixels & 255)
  }
  return '\xb0\x82' + side(x) + '\xba\x82' + side(y)
}

async function bytes(video: Blob, offset: number, length: number) {
  const slice = await video.slice(offset, offset + length).arrayBuffer()
  return String.fromCharCode(...new Uint8Array(slice))
}

async function oldPreview(video: Blob, ratio: string) {
  // Treat unknown files as finished clips. In particular, WebM or VP8 alone proves nothing.
  const head = await bytes(video, 0, 1536)
  if (
    !head.startsWith('\x1a\x45\xdf\xa3') ||
    !head.includes('\x42\x82\x84webm') ||
    !head.includes('\x86\x85V_VP8')
  )
    return false
  const size = dimensions(ratio)
  if (head.includes('https://github.com/Vanilagy/webm-muxer')) {
    // webm-muxer reserves 8 KiB for private codec data. Skip that padding and
    // verify the 12 fps DefaultDuration (83,333,333 ns) and exact preview size.
    const track = head.includes(size) ? head : await bytes(video, 8192, 512)
    return track.includes('\x23\xe3\x83\x84\x04\xf7\x90\xd5') && track.includes(size)
  }
  // WebView2 MediaRecorder fallback. Only accept a silent Chrome video track.
  return (
    head.includes('\x4d\x80\x86Chrome') &&
    head.includes('\x57\x41\x86Chrome') &&
    head.includes(size) &&
    !head.includes('\x83\x81\x02')
  )
}

// Only called on fresh IndexedDB records. Keep probes bounded even across many projects.
export async function markLegacyPreviews(projects: Pick<Project, 'episodes' | 'ratio'>[]) {
  const pending: { shot: Shot; video: Blob; ratio: string }[] = []
  for (const { episodes, ratio } of projects) {
    for (const { shots } of episodes) {
      for (const shot of shots) {
        const video = shot.video
        if (
          shot.videoSource ||
          !(video instanceof Blob) ||
          'name' in video ||
          !/^video\/webm(?:;|$)/i.test(video.type)
        )
          continue
        pending.push({ shot, video, ratio })
      }
    }
  }
  async function worker() {
    while (pending.length) {
      const { shot, video, ratio } = pending.pop()!
      if (await oldPreview(video, ratio).catch(() => false)) shot.videoSource = 'demo'
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, pending.length) }, worker))
}
