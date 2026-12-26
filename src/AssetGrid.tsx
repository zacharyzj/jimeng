import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { observeCards } from './observeCards.ts'
import type { Asset } from './types.ts'
import type { BatchOptions } from './ImageBatch.tsx'

const initialCards = 20

type RenderAsset = (asset: Asset) => ReactNode

function AssetSlot({
  asset,
  watch,
  eager,
  selected,
  render,
}: {
  asset: Asset
  watch?: ReturnType<typeof observeCards>
  eager: boolean
  selected?: BatchOptions
  render: RenderAsset
}) {
  const card = useRef<HTMLElement>(null)
  const [near, show] = useState(eager)
  const [focused, focus] = useState(false)
  useEffect(() => {
    if (watch && card.current) return watch(card.current, show)
  }, [watch])
  useEffect(() => {
    if (!selected) return
    // A task visit can clear the current filters and move this card several
    // rows down. Scroll once the updated grid has been laid out.
    const frame = requestAnimationFrame(() => card.current?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [selected])

  // Keep the article in the tab order and preserve its controls while focused.
  // A targeted card can be opened immediately, without rendering all prior rows.
  const full = !watch || near || focused || !!selected
  return (
    <article
      ref={card}
      className={
        full
          ? 'pr-card' + (selected ? ' discussing' : '')
          : 'pr-asset-gap' + (asset.imageOutdated ? ' outdated' : '')
      }
      aria-label={[asset.name, asset.variant].filter(Boolean).join(' · ')}
      tabIndex={full ? -1 : 0}
      onFocus={() => focus(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) focus(false)
      }}
    >
      {full && render(asset)}
    </article>
  )
}

export function AssetGrid({
  assets,
  assetId,
  assetView,
  children,
}: {
  assets: Asset[]
  assetId?: string
  assetView: BatchOptions
  children: RenderAsset
}) {
  const watch = useMemo(() => observeCards('.work-area', 540), [])
  return (
    <div className="pr-grid">
      {assets.map((asset, i) => (
        <AssetSlot
          key={asset.id}
          asset={asset}
          watch={assets.length > initialCards ? watch : undefined}
          eager={i < initialCards}
          selected={asset.id === assetId ? assetView : undefined}
          render={children}
        />
      ))}
    </div>
  )
}
