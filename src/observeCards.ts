// Keep one observer per scroll area. Only the slots crossing the margin need
// to update, even when the collection has hundreds of assets.
export function observeCards(container: string, margin: number) {
  let observer: IntersectionObserver | undefined
  const listeners = new WeakMap<Element, (near: boolean) => void>()
  return (node: Element, show: (near: boolean) => void) => {
    if (typeof IntersectionObserver === 'undefined') {
      show(true)
      return
    }
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting)
      },
      { root: node.closest(container), rootMargin: margin + 'px 0px' },
    )
    listeners.set(node, show)
    observer.observe(node)
    return () => {
      observer?.unobserve(node)
      listeners.delete(node)
    }
  }
}
