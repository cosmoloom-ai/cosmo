import { useVirtualizer } from '@tanstack/react-virtual'
import { type ClipboardEvent, type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Table } from '../../../../core/csv'
import { Icon } from '../../../kit/icon'
import { MAC } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import styles from './table.module.css'

/** A cell by its place in the file; row 0 is the header. */
export interface CellAt {
  row: number
  column: number
}

const ROW = 30
const HEAD = 34
const NARROW = 64
const WIDE = 340
/** So many rows before the last one `onEnd` is called. */
const NEAR = 60
const NUMBER_WIDTH = 7.6
/** In a column of numbers the digits are all as wide as the widest. */
const DIGIT_WIDTH = 8.6
/** The rows a column's width and kind are told from. */
const SAMPLE = 200

/** How wide each column is, and which hold numbers. */
function lookAt({ rows }: Table, columns: number): { widths: number[]; numeric: boolean[] } {
  const widths = new Array<number>(columns).fill(0)
  const numbers = new Array<number>(columns).fill(0)
  const words = new Array<number>(columns).fill(0)
  rows.slice(0, SAMPLE).forEach(({ cells }, row) => cells.forEach((cell, i) => {
    widths[i] = Math.max(widths[i]!, Math.min(cell.length, 60) + (row === 0 ? 3 : 0))
    if (row > 0 && cell.trim()) (/^[-+]?[\d.,]+(e[-+]?\d+)?\s*%?$/i.test(cell.trim()) ? numbers : words)[i]!++
  }))
  const numeric = numbers.map((n, i) => n > 0 && words[i] === 0)
  return { widths: widths.map((letters, i) => Math.round(Math.min(WIDE, Math.max(NARROW, letters * (numeric[i] ? DIGIT_WIDTH : NUMBER_WIDTH) + 24)))), numeric }
}

interface TableGridProps {
  table: Table
  /** The rows of the file in the order they are shown; null: as they are. */
  order: readonly number[] | null
  columns: number
  /** A row before the first: none is picked. */
  at: CellAt
  readOnly: boolean
  sort: { column: number; direction: 'up' | 'down' } | null
  onAt: (cell: CellAt) => void
  /** Without it a press on the head of a column sorts by it. */
  onEdit?: (cell: CellAt, value: string) => void
  onSort: (column: number) => void
  onUndo?: (back: boolean) => void
  onMenu?: (event: MouseEvent, cell: CellAt) => void
  /** The last rows come into view: there may be more to read. */
  onEnd?: () => void
}

/** The cells of a table. Only those in view are drawn, both ways. */
export function TableGrid({ table, order, columns, at, readOnly, sort, onAt, onEdit, onSort, onUndo, onMenu, onEnd }: TableGridProps) {
  const box = useRef<HTMLDivElement>(null)
  /** What is written into the cell at `at`; null while none is edited. */
  const [draft, setDraft] = useState<string | null>(null)
  const { widths, numeric } = useMemo(() => lookAt(table, columns), [table, columns])
  const count = table.rows.length
  const gutter = String(count).length * NUMBER_WIDTH + 24
  const rowAt = (shown: number): number => order?.[shown] ?? shown
  const shownAt = useMemo(() => (order ? new Map(order.map((row, i) => [row, i])) : null), [order])
  const place = shownAt?.get(at.row) ?? at.row

  const rows = useVirtualizer({ count: Math.max(0, count - 1), getScrollElement: () => box.current, estimateSize: () => ROW, overscan: 6, scrollPaddingStart: HEAD, paddingStart: HEAD })
  const cells = useVirtualizer({ count: columns, horizontal: true, getScrollElement: () => box.current, estimateSize: (i) => widths[i] ?? NARROW, overscan: 2, paddingStart: gutter, scrollPaddingStart: gutter })
  useLayoutEffect(() => void cells.measure(), [cells, widths, gutter])
  const total = { width: cells.getTotalSize(), height: rows.getTotalSize() }

  useEffect(() => {
    if (place > 0) rows.scrollToIndex(place - 1)
    cells.scrollToIndex(at.column)
  }, [place, at.column, rows, cells])

  const last = rows.getVirtualItems().at(-1)?.index ?? 0
  useEffect(() => {
    if (last >= count - 1 - NEAR) onEnd?.()
  }, [last, count, onEnd])

  const finish = (keep: boolean, next?: CellAt): void => {
    if (keep && draft !== null) onEdit?.(at, draft)
    setDraft(null)
    if (next) onAt(next)
    box.current?.focus()
  }
  const near = (down: number, right: number): CellAt => ({ row: rowAt(Math.min(count - 1, Math.max(0, place + down))), column: Math.min(columns - 1, Math.max(0, at.column + right)) })
  const valueAt = ({ row, column }: CellAt): string => table.rows[row]?.cells[column] ?? ''

  const byKey = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    const mod = MAC ? event.metaKey : event.ctrlKey
    const page = Math.max(1, Math.floor((box.current!.clientHeight - HEAD) / ROW) - 1)
    if (draft !== null) {
      if (event.key === 'Enter' && !event.shiftKey) finish(true, near(1, 0))
      else if (event.key === 'Tab') finish(true, near(0, event.shiftKey ? -1 : 1))
      else if (event.key === 'Escape') finish(false)
      else return
    } else if (mod && event.key.toLowerCase() === 'z') onUndo?.(!event.shiftKey)
    else if (mod && event.key.toLowerCase() === 'y') onUndo?.(false)
    else if (mod || event.altKey) return
    else if (event.key === 'ArrowDown') onAt(near(1, 0))
    else if (event.key === 'ArrowUp') onAt(near(-1, 0))
    else if (event.key === 'ArrowRight') onAt(near(0, 1))
    else if (event.key === 'ArrowLeft') onAt(near(0, -1))
    else if (event.key === 'Tab' && (event.shiftKey ? at.column > 0 : at.column < columns - 1)) onAt(near(0, event.shiftKey ? -1 : 1))
    else if (event.key === 'PageDown') onAt(near(page, 0))
    else if (event.key === 'PageUp') onAt(near(-page, 0))
    else if (event.key === 'Home') onAt({ ...at, column: 0 })
    else if (event.key === 'End') onAt({ ...at, column: columns - 1 })
    else if (event.key === 'Enter' && place === 0 && !onEdit) onSort(at.column)
    else if (readOnly) return
    else if (event.key === 'Enter' || event.key === 'F2') setDraft(valueAt(at))
    else if (event.key === 'Delete' || event.key === 'Backspace') onEdit?.(at, '')
    else if (event.key.length === 1) setDraft(event.key)
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  const copy = (event: ClipboardEvent): void => {
    if (draft !== null || window.getSelection()?.toString()) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', valueAt(at))
  }
  const paste = (event: ClipboardEvent): void => {
    if (draft !== null || readOnly) return
    event.preventDefault()
    onEdit?.(at, event.clipboardData.getData('text/plain').replace(/\r?\n$/, ''))
  }

  const cell = (row: number, column: number, start: number, width: number): ReactNode => {
    const isAt = at.row === row && at.column === column
    const value = valueAt({ row, column })
    const isHead = row === 0
    const sorts = isHead && !onEdit
    return (
      <div
        key={column} role={isHead ? 'columnheader' : 'gridcell'} aria-selected={isAt} aria-label={isAt ? t('csv.cell', { row: row + 1, column: column + 1 }) : undefined} className={isHead ? styles.head : styles.cell} style={{ left: start, width }} data-numeric={numeric[column] || undefined} data-sorts={sorts || undefined}
        data-testid="csv-cell" data-at={`${row}:${column}`}
        onClick={sorts ? () => onSort(column) : undefined} onMouseDown={(event) => { if (event.button === 0 && !sorts && !(isAt && draft !== null)) finish(true, { row, column }) }}
        onDoubleClick={() => !readOnly && setDraft(value)} onContextMenu={(event) => { finish(true, { row, column }); onMenu?.(event, { row, column }) }}
      >
        {isAt && draft !== null
          ? <input autoFocus value={draft} spellCheck={false} aria-label={t('csv.edit_cell')} data-testid="csv-input" onMouseDown={(event) => event.stopPropagation()} onChange={(event) => setDraft(event.target.value)} onBlur={() => draft !== null && finish(true)} />
          : <span className="cut" data-tip={value} data-tip-when="cut">{value}</span>}
        {isHead && draft === null && (
          <button type="button" tabIndex={-1} className={styles.sort} data-on={sort?.column === column || undefined} aria-label={t('csv.sort')} data-tip={t('csv.sort')} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); onSort(column) }}>
            <Icon name={sort?.column !== column ? 'arrow-up-down' : sort.direction === 'up' ? 'arrow-up' : 'arrow-down'} size={11} />
          </button>
        )}
      </div>
    )
  }
  return (
    <div ref={box} role="grid" tabIndex={0} aria-rowcount={count} aria-colcount={columns} className={styles.grid} onKeyDown={byKey} onCopy={copy} onPaste={paste} data-testid="csv">
      <div className={styles.all} style={{ width: total.width, height: total.height }}>
        <div role="row" className={styles.headRow} style={{ height: HEAD }}>
          <div className={styles.corner} style={{ width: gutter }} />
          {cells.getVirtualItems().map(({ index, start, size }) => cell(0, index, start, size))}
        </div>
        {rows.getVirtualItems().map((shown) => {
          const row = rowAt(shown.index + 1)
          return (
            <div key={shown.key} role="row" className={styles.row} data-at={at.row === row || undefined} style={{ height: ROW, transform: `translateY(${shown.start}px)` }}>
              <div className={styles.number} style={{ width: gutter }}>{row}</div>
              {cells.getVirtualItems().map(({ index, start, size }) => cell(row, index, start, size))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
