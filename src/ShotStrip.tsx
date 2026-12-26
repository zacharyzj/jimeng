import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Shot } from './types.ts'

const width = 122
const gap = 10
const stride = width + gap
const overscan = 2

type Props = {
  shots: Shot[]
  pos: number
  visible: boolean
  choose: (index: number) => void
  children: (shot: Shot, index: number) => ReactNode
}

export function ShotStrip({ shots, pos, visible, choose, children }: Props) {
  const strip = useRef<HTMLDivElement>(null)
  const current = useRef<HTMLButtonElement>(null)
  const focusSelection = useRef(false)
  const [range, setRange] = useState({ start: 0, end: 0 })
  const count = shots.length
  const virtual = count > 24

  function measure() {
    const el = strip.current
    if (!virtual || !el?.clientWidth) return
    const start = Math.max(0, Math.floor(el.scrollLeft / stride) - overscan)
    const end = Math.min(count, Math.ceil((el.scrollLeft + el.clientWidth) / stride) + overscan)
    setRange((old) => (old.start === start && old.end === end ? old : { start, end }))
  }

  useLayoutEffect(() => {
    const el = strip.current
    if (!visible || !el) return
    function reveal() {
      if (!el?.clientWidth) return
      const viewport = el.clientWidth - 2 // one pixel of padding on each side
      const left = pos * stride
      if (left < el.scrollLeft || left + width > el.scrollLeft + viewport)
        el.scrollLeft = left + (width - viewport) / 2
      measure()
    }
    reveal()
    if (focusSelection.current) {
      focusSelection.current = false
      current.current?.focus({ preventScroll: true })
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    return () => observer.disconnect()
  }, [pos, count, visible])

  function navigate(e: KeyboardEvent, i: number) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    let next: number
    if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = count - 1
    else if (e.key === 'ArrowLeft') next = Math.max(0, i - 1)
    else if (e.key === 'ArrowRight') next = Math.min(count - 1, i + 1)
    else return
    e.preventDefault()
    if (next === pos) current.current?.focus()
    else {
      focusSelection.current = true
      choose(next)
    }
  }

  // Keep one tab stop even when the user scrolls away from the selected shot.
  const indices: number[] = []
  const start = virtual ? range.start : 0
  const end = virtual ? Math.min(range.end, count) : count
  if (pos < start) indices.push(pos)
  for (let i = start; i < end; i++) indices.push(i)
  if (pos >= end && pos >= start) indices.push(pos)
  return (
    <div className="pr-strip" ref={strip} onScroll={measure} role="toolbar" aria-label="镜头列表">
      <div className="pr-strip-track" style={{ width: count * stride - gap }}>
        {indices.map((i, n) => (
          <button
            key={shots[i].id}
            data-shot-index={i}
            ref={pos === i ? current : null}
            style={{ width, marginInlineStart: n ? (i - indices[n - 1]) * stride - width : i * stride }}
            tabIndex={virtual && pos !== i ? -1 : 0}
            aria-pressed={pos === i}
            title={shots[i].description}
            onClick={() => choose(i)}
            onKeyDown={(e) => navigate(e, i)}
          >
            {children(shots[i], i)}
          </button>
        ))}
      </div>
    </div>
  )
}
