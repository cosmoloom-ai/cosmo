import { useVirtualizer } from '@tanstack/react-virtual'
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GLIDE } from './glide'
import { isMoving } from './leave'

interface ListProps<T> {
  items: readonly T[]
  keyOf: (item: T, index: number) => string | number
  /** The height of a row; rows that differ are measured when `measure` is set and this is the guess. */
  rowHeight: number | ((item: T, index: number) => number)
  measure?: boolean
  /** Keeps this row in view when it changes (the row picked with the keyboard). */
  active?: number | null
  /** Its rows fold: those under one that opens or closes glide to their new place, and what was folded away comes in. */
  folds?: boolean
  children: (item: T, index: number) => ReactNode
  className?: string
  style?: CSSProperties
  role?: string
  label?: string
}

/** A scrolling list that draws only the rows in view, however many there are. */
export function VirtualList<T>({ items, keyOf, rowHeight, measure, active, folds = false, children, className, style, role, label }: ListProps<T>) {
  const box = useRef<HTMLDivElement>(null)
  // Room above the first row moves all rows down, which the virtualizer does not see: the active one would be cut at the bottom.
  const [above, setAbove] = useState(0)
  useLayoutEffect(() => setAbove(Number.parseFloat(getComputedStyle(box.current!).paddingTop) || 0), [])
  const list = useVirtualizer({
    count: items.length,
    getScrollElement: () => box.current,
    estimateSize: (i) => (typeof rowHeight === 'number' ? rowHeight : rowHeight(items[i]!, i)),
    getItemKey: (i) => keyOf(items[i]!, i),
    overscan: 8,
    scrollPaddingEnd: above
  })
  useEffect(() => {
    if (active !== null && active !== undefined && active >= 0) list.scrollToIndex(active)
  }, [active, above, list])
  const rows = list.getVirtualItems()
  const before = useRef<{ items: readonly T[]; starts: Map<string, number> }>(null)
  useLayoutEffect(() => {
    if (!folds) return
    const last = before.current
    const starts = new Map(rows.map((row) => [String(row.key), row.start]))
    before.current = { items, starts }
    // Scrolling brings rows, too: those are not new.
    if (!last || last.items === items || !isMoving()) return
    for (const row of box.current!.querySelectorAll<HTMLElement>(':scope > div > [data-key]')) {
      const [was, is] = [last.starts.get(row.dataset.key!), starts.get(row.dataset.key!)!]
      if (was !== is) row.animate([was === undefined ? { opacity: 0 } : { transform: `translateY(${was}px)` }, {}], GLIDE)
    }
  })
  return (
    <div ref={box} role={role} aria-label={label} className={className} style={{ overflowY: 'auto', height: '100%', ...style }}>
      <div role="presentation" style={{ position: 'relative', height: list.getTotalSize() }}>
        {rows.map((row) => (
          <div key={row.key} role="presentation" ref={measure ? list.measureElement : undefined} data-index={row.index} data-key={folds ? row.key : undefined} style={{ position: 'absolute', insetInline: 0, top: 0, height: measure ? undefined : row.size, transform: `translateY(${row.start}px)` }}>
            {children(items[row.index]!, row.index)}
          </div>
        ))}
      </div>
    </div>
  )
}
