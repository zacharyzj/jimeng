import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Check, ChevronDown, X } from 'lucide-react'
import { labels } from './project.ts'
import { providerIds, type Provider } from './types.ts'
import { canUse, loginPending, type Connections } from './api.ts'

export type WaitInfo = { since: number; service: string; minutes: number; queued?: boolean }
export function RenderTime({ since, service, minutes, queued }: WaitInfo) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  return (
    <small>
      {service} · 已等待 {Math.floor(seconds / 60)} 分 {seconds % 60} 秒
      <br />
      {queued ? '出队后' : '本次'}上限 {minutes} 分钟
    </small>
  )
}

export function useMediaUrl(source?: string | Blob) {
  const [current, setCurrent] = useState<{ source: Blob; url: string }>()
  useLayoutEffect(() => {
    if (!(source instanceof Blob)) {
      setCurrent(undefined)
      return
    }
    const url = URL.createObjectURL(source)
    setCurrent({ source, url })
    return () => URL.revokeObjectURL(url)
  }, [source])
  if (typeof source === 'string') return source
  return current?.source === source ? current?.url : undefined
}

export function Modal({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="modal-body">
        <header className="row spread">
          <h2>{title}</h2>
          <button className="icon-btn" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  )
}

export function Pop({
  icon,
  label,
  children,
  title,
}: {
  icon: ReactNode
  label: string
  title?: string
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const anchor = ref.current
    const pop = panel.current
    const page = anchor?.closest<HTMLElement>('.page')
    if (!open || !anchor || !pop || !page) return
    // The page itself can scroll inside the desktop window. Keep the menu
    // inside that visible area even when wrapping controls move the trigger.
    const position = () => {
      const box = anchor.getBoundingClientRect()
      const bounds = page.getBoundingClientRect()
      const edge = 8
      const above = box.top - bounds.top - 2 * edge
      const below = bounds.top + page.clientHeight - box.bottom - 2 * edge
      const flip = below < pop.scrollHeight + 2 && above > below
      pop.classList.toggle('above', flip)
      pop.style.maxHeight = Math.max(0, flip ? above : below) + 'px'
      const rightLimit = bounds.left + page.clientWidth - pop.offsetWidth - edge
      const left = Math.max(bounds.left + edge, Math.min(box.left, rightLimit))
      pop.style.left = left - box.left + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(page)
    observer.observe(anchor)
    page.addEventListener('scroll', position)
    return () => {
      observer.disconnect()
      page.removeEventListener('scroll', position)
    }
  }, [open])
  function close() {
    setOpen(false)
    ref.current?.querySelector('button')?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!open) return
    const click = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', click)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', click)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div className="popover" ref={ref}>
      <button aria-expanded={open} title={title} className="chip" onClick={() => setOpen(!open)}>
        {icon}
        {label}
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="pop" ref={panel}>
          {children(close)}
        </div>
      )}
    </div>
  )
}

export function AgentSelect({
  value,
  onChange,
  connections,
  name,
  placeholder,
}: {
  value: Provider
  onChange: (value: Provider) => void
  connections?: Connections
  name: string
  placeholder?: string
}) {
  return (
    <select aria-label={name} value={value} onChange={(e) => onChange(e.target.value as Provider)}>
      {providerIds.map((id) => (
        <option key={id} value={id}>
          {labels[id]}
          {loginPending(id, connections) ? ' · 待验证' : !canUse(id, connections) ? ' · 待接入' : ''}
        </option>
      ))}
      <option value="demo" disabled={!!placeholder}>
        {placeholder || labels.demo}
      </option>
    </select>
  )
}

export function CheckBadge() {
  return (
    <i className="check-badge">
      <Check size={13} strokeWidth={3} />
    </i>
  )
}
