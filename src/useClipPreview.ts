import { useLayoutEffect, useRef } from 'react'

// Keep the next decoder off-DOM until its turn. Move that exact element into
// the player, so its buffered first frame isn't lost to a second src assignment.
function prepare(source: Blob) {
  const video = document.createElement('video')
  const url = URL.createObjectURL(source)
  video.preload = 'auto'
  video.playsInline = true
  video.src = url
  return {
    source,
    video,
    url,
    release() {
      video.pause()
      video.remove()
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
    },
  }
}

export function useClipPreview(shotId: string | undefined, source: Blob | undefined, next?: Blob) {
  const host = useRef<HTMLDivElement>(null)
  const downloadLink = useRef<HTMLAnchorElement>(null)
  const clip = useRef<HTMLVideoElement>(null)
  const pending = useRef<ReturnType<typeof prepare> | undefined>(undefined)

  useLayoutEffect(() => {
    if (!source || !host.current) return
    const item = pending.current?.source === source ? pending.current : prepare(source)
    if (item === pending.current) pending.current = undefined
    item.video.controls = true
    host.current.appendChild(item.video)
    clip.current = item.video
    if (downloadLink.current) downloadLink.current.href = item.url
    return () => {
      clip.current = null
      item.release()
    }
  }, [shotId, source])

  // Reconcile after promoting the previous buffer. A changed shot order, a
  // replacement video or leaving playback invalidates only the obsolete buffer.
  useLayoutEffect(() => {
    if (pending.current?.source === next) return
    pending.current?.release()
    pending.current = next ? prepare(next) : undefined
  }, [shotId, source, next])
  useLayoutEffect(
    () => () => {
      pending.current?.release()
      pending.current = undefined
    },
    [],
  )
  return { host, clip, downloadLink }
}
