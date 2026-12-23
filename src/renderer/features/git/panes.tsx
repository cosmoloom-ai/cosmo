import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { IconButton } from '../../kit/button'
import { VirtualList } from '../../kit/list'
import { t } from '../../lib/i18n'
import styles from './git.module.css'

interface PanesProps {
  /** Something is picked: it stands beside the list, or in its place where there is no room for both. */
  picked: boolean
  onClose: () => void
  /** The list needs room of its own beside what is picked. */
  wide?: boolean
  /** A third pane at the start; `open`: it stands alone where it has no room. */
  places?: { open: boolean }
  children: ReactNode
}

/** A list and what is picked in it. Escape closes what is picked. */
export function Panes({ picked, onClose, wide, places, children }: PanesProps) {
  const press = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || !picked || (event.target as Element).matches('input, textarea')) return
    event.preventDefault()
    onClose()
  }
  const mark = (on: boolean | undefined): '' | undefined => (on ? '' : undefined)
  return (
    <div className={styles.panes} data-picked={mark(picked)} data-wide={mark(wide && picked)} data-alone={mark(!picked && !places)} data-places={mark(places !== undefined)} data-open={mark(places?.open)} onKeyDown={press}>
      {children}
    </div>
  )
}

interface RowsProps<T> {
  label: string
  items: readonly T[]
  keyOf: (item: T) => string
  /** The key of the picked one. */
  picked: string | null
  height: number | ((item: T) => number)
  pick: (item: T) => void
  /** Enter, or a double click. */
  enter?: (item: T) => void
  menu?: (event: MouseEvent, item: T) => void
  /** Rows that only head the ones below them: they draw themselves and are passed over. */
  isHead?: (item: T) => boolean
  className?: string
  children: (item: T) => ReactNode
}

/** A list one goes through with the arrow keys; `children` says what a row shows. */
export function Rows<T>({ label, items, keyOf, picked, height, pick, enter, menu, isHead, className, children }: RowsProps<T>) {
  const at = items.findIndex((item) => keyOf(item) === picked)
  const next = (from: number, by: 1 | -1): T | undefined => {
    let to = from
    while (items[to] !== undefined && isHead?.(items[to]!)) to += by
    return items[to]
  }
  const press = (event: KeyboardEvent): void => {
    if (event.target !== event.currentTarget) return
    const to = event.key === 'ArrowDown' ? next(at + 1, 1) : event.key === 'ArrowUp' ? next(at - 1, -1) : event.key === 'Home' ? next(0, 1) : event.key === 'End' ? next(items.length - 1, -1) : undefined
    if (to !== undefined) pick(to)
    else if (event.key === 'Enter' && enter && items[at] !== undefined) enter(items[at])
    else return
    event.preventDefault()
  }
  return (
    <div className={styles.rows} role="listbox" tabIndex={0} aria-label={label} onKeyDown={press}>
      <VirtualList items={items} keyOf={keyOf} rowHeight={height} active={at}>
        {(item) => isHead?.(item) ? children(item) : (
          <div
            role="option" aria-selected={keyOf(item) === picked} className={className ? `${styles.row} ${className}` : styles.row}
            onClick={() => pick(item)} onDoubleClick={enter && (() => enter(item))} onContextMenu={menu && ((event) => menu(event, item))}
          >
            {children(item)}
          </div>
        )}
      </VirtualList>
    </div>
  )
}

/** Goes back to the list where only one of both fits. */
export const Back = ({ onClick }: { onClick: () => void }) => <span className={styles.back}><IconButton icon="arrow-left" size={26} tip={t('forge.back')} onClick={onClick} /></span>
