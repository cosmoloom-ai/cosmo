/**
 * A file's diff: unified or side by side, with the words that changed, the language's colours, what lies between the hunks, pictures
 * and files that are no text. Only the lines in view are drawn, so its length does not matter.
 *
 * `<DiffView diff={…} />` shows a `FileDiff` and nothing else. What more it can do comes with what it is given: `loadLines` opens the
 * lines between hunks, `loadPicture` shows pictures, `tools` are buttons on each change, `box` is what opens under lines picked by their
 * numbers, `notes` stand under their lines. Its `ref` steps through the changes. The user's choices (side by side, wrapping…) are the
 * app's own (`prefs.diff`); `DiffOptions` are their menu items. Give it a `key` per file: what was opened belongs to that file.
 */
import { useVirtualizer } from '@tanstack/react-virtual'
import { type CSSProperties, type PointerEvent, type ReactNode, type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FileDiff, Picked } from '../../../shared/review'
import { Icon, type IconName } from '../../kit/icon'
import { MenuItem } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { setPrefs, usePrefs } from '../../lib/prefs'
import { type Sides, useColours } from './colours'
import styles from './diff.module.css'
import { CellView, Code, lineClass, lookOf } from './line'
import { PictureDiff } from './pictures'
import { buildRows, type Cell, type Opened, pickedIn, type Row, widest } from './rows'
import { changedWords, type Ranges } from './words'

/** Lines the user picked: what a note is about, or what is staged. */
export interface Pick {
  /** The last line, by its number in the new file, and the first when there are several. */
  line: number
  start: number | null
  /** The text of the last line. */
  anchor: string
  /** The changed ones among them. */
  changed: Picked | null
}

/** Something that can be done with one change. */
export interface BlockTool {
  label: string
  icon: IconName
  run: (picked: Picked) => void
}

export interface DiffHandle {
  /** Goes to the next or the previous change; false when there is none. */
  step: (by: 1 | -1) => boolean
  focus: () => void
}

interface DiffViewProps {
  diff: FileDiff
  loadLines?: () => Promise<string[] | null>
  loadPicture?: (side: 'old' | 'new') => Promise<Uint8Array | null>
  tools?: readonly BlockTool[]
  /** What opens under picked lines; `done` closes it. */
  box?: (pick: Pick, done: () => void) => ReactNode
  /** What stands under a line of the new file. */
  notes?: readonly { id: string; line: number }[]
  note?: (id: string) => ReactNode
  /** Marks who wrote each line. */
  showAuthors?: boolean
  ref?: Ref<DiffHandle>
}

const LINE = 20
const GAP = 28
/** Lines a gap opens at once. */
const MORE = 20
/** Below this there is no room for two sides. */
const LEAST_SPLIT = 640

export function DiffView(props: DiffViewProps) {
  const { diff, loadPicture } = props
  if (diff.picture && loadPicture && diff.kind !== 'same') return <PictureDiff key={diff.stamp} diff={diff} load={loadPicture} />
  if (diff.kind === 'text' || (diff.kind === 'same' && diff.old_path === null && diff.lines.length > 0)) return <TextDiff {...props} />
  if (diff.kind === 'same' && diff.old_path !== null) return <div className={styles.quiet}>{t('diff.moved', { from: diff.old_path })}</div>
  return <div className={styles.quiet}>{t(`diff.${diff.kind}`)}</div>
}

type Item = Row | { kind: 'extra'; id: string }

function TextDiff({ diff, loadLines, tools, box, notes, note, showAuthors, ref }: DiffViewProps) {
  const options = usePrefs((prefs) => prefs.diff)
  const list = useRef<HTMLDivElement>(null)
  const shift = useRef<HTMLDivElement>(null)
  const width = useWidth(list)
  const split = options.split && width >= LEAST_SPLIT
  const { wrap, spaces } = options
  const file = useFile(diff, loadLines)
  const [opened, setOpened] = useState<Opened>(new Map())
  const { rows, blocks, mates } = useMemo(() => buildRows(diff.lines, { split, opened, file: file ?? null, tail: file !== null }), [diff.lines, split, opened, file])
  const sides = useColours(diff.path, diff.lines, file)
  const columns = useMemo(() => widest(diff.lines), [diff.lines])
  const [current, setCurrent] = useState(-1)
  const [hovered, setHovered] = useState(-1)
  const [picked, setPicked] = useState<{ from: number; to: number; open: boolean } | null>(null)

  const items = useMemo((): Item[] => {
    const under = Map.groupBy(notes ?? [], ({ line }) => line)
    const at = picked?.open ? Math.max(picked.from, picked.to) : -1
    if (under.size === 0 && at < 0) return rows
    return rows.flatMap((row, i): Item[] => {
      const cell = newCell(row)
      const mine = cell ? (under.get(cell.no) ?? []) : []
      return [row, ...mine.map(({ id }): Item => ({ kind: 'extra', id })), ...(i === at ? [{ kind: 'extra' as const, id: 'box' }] : [])]
    })
  }, [rows, notes, picked])
  /** Where each row is among the items, and back. */
  const places = useMemo(() => {
    const rowAt = new Int32Array(items.length).fill(-1)
    const itemAt = new Int32Array(rows.length)
    let row = 0
    items.forEach((item, i) => {
      if (item.kind === 'extra') return
      rowAt[i] = row
      itemAt[row++] = i
    })
    return { rowAt, itemAt }
  }, [items, rows])

  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement: () => list.current,
    estimateSize: (i) => (items[i]!.kind === 'extra' ? 96 : items[i]!.kind === 'gap' ? GAP : LINE),
    getItemKey: (i) => keyOf(items[i]!, i),
    overscan: 16
  })
  useLayoutEffect(() => virtual.measure(), [virtual, wrap, split])
  const shown = virtual.getVirtualItems()
  const firstVisible = places.rowAt[virtual.range?.startIndex ?? 0] ?? 0
  const active = hovered >= 0 ? hovered : current
  const holder = blocks[active] ? Math.max(blocks[active].row, firstVisible) : -1

  const focus = useCallback(() => list.current?.focus({ preventScroll: true }), [])
  useImperativeHandle(ref, () => ({
    focus,
    step(by) {
      const from = current >= 0 ? current + by : by > 0 ? blocks.findIndex(({ last }) => last >= firstVisible) : blocks.findLastIndex(({ row }) => row < firstVisible)
      if (from < 0 || !blocks[from]) return false
      setCurrent(from)
      setHovered(-1)
      virtual.scrollToIndex(places.itemAt[blocks[from].row]!, { align: 'center' })
      return true
    }
  }), [blocks, current, firstVisible, focus, places, virtual])

  const pick = useMemo(() => (picked ? pickOf(rows, Math.min(picked.from, picked.to), Math.max(picked.from, picked.to)) : null), [picked, rows])
  const closePick = useCallback(() => {
    setPicked(null)
    focus()
  }, [focus])

  const rowUnder = (target: EventTarget): number => Number((target as Element).closest<HTMLElement>('[data-row]')?.dataset.row ?? -1)
  const startPick = (event: PointerEvent): void => {
    const row = rowUnder(event.target)
    if (!box || event.button !== 0 || row < 0 || !(event.target as Element).classList.contains(styles.no!)) return
    event.preventDefault()
    setPicked({ from: event.shiftKey && picked ? picked.from : row, to: row, open: false })
    const end = (): void => setPicked((now) => now && { ...now, open: true })
    window.addEventListener('pointerup', end, { once: true })
  }
  const hover = (event: PointerEvent): void => {
    const row = rowUnder(event.target)
    if (picked && !picked.open && row >= 0 && row !== picked.to) setPicked({ ...picked, to: row })
    const block = row < 0 ? -1 : blockOf(rows[row])
    if (tools && block !== hovered) setHovered(block)
  }
  const openPick = (): void => {
    const block = blocks[current]
    if (box && block) setPicked({ from: block.row, to: block.last, open: true })
  }

  const isPicked = (row: number): boolean => picked !== null && row >= Math.min(picked.from, picked.to) && row <= Math.max(picked.from, picked.to)
  const measured = (item: Item): boolean => item.kind === 'extra' || (wrap && item.kind !== 'gap')
  const open = (row: Extract<Row, { kind: 'gap' }>, to: 'top' | 'bottom' | 'all'): void => setOpened((now) => {
    const [top, bottom] = now.get(row.id) ?? [0, 0]
    return new Map(now).set(row.id, to === 'all' ? [Infinity, 0] : to === 'top' ? [top + MORE, bottom] : [top, bottom + MORE])
  })

  const content = (item: Item, row: number): ReactNode => {
    if (item.kind === 'extra') return <div className={styles.extra}>{item.id === 'box' ? pick && box?.(pick, closePick) : note?.(item.id)}</div>
    if (item.kind === 'meta') return <div className={styles.meta}>{item.text}</div>
    if (item.kind === 'gap') return <GapRow gap={item} canOpen={file !== null && file !== undefined} open={(to) => open(item, to)} />
    // The box of a picked change has them itself.
    const toolbar = tools && !picked?.open && row === holder && item.block === active && (
      <span className={styles.tools}>
        <span>{tools.map(({ label, icon, run }) => <button key={label} type="button" onClick={() => run(blocks[active]!.picked)}><Icon name={icon} size={12} />{label}</button>)}</span>
      </span>
    )
    const isCurrent = item.block >= 0 && item.block === current
    const look = { diff, sides, mates, spaces }
    if (item.kind === 'line') {
      return (
        <div className={lineClass(lookOf(item.cell), isPicked(row), isCurrent)} data-row={row}>
          {showAuthors && <AuthorMark diff={diff} cell={item.cell} />}
          <CellView cell={item.cell} numbered={item.cell.kind !== 'removed'}><CellCode cell={item.cell} no={item.cell.no} {...look} /></CellView>
          {toolbar}
        </div>
      )
    }
    return (
      <div className={lineClass(undefined, isPicked(row), isCurrent)} data-row={row}>
        <div className={`${styles.half} ${lookOf(item.left) ?? ''}`}>{item.left && <CellView cell={item.left} numbered><CellCode cell={item.left} no={item.right?.no ?? item.left.no} {...look} /></CellView>}</div>
        <div className={`${styles.half} ${lookOf(item.right) ?? ''}`}>
          {item.right && showAuthors && <AuthorMark diff={diff} cell={item.right} />}
          {item.right && <CellView cell={item.right} numbered><CellCode cell={item.right} no={item.right.no} {...look} /></CellView>}
          {toolbar}
        </div>
      </div>
    )
  }

  const total = virtual.getTotalSize()
  return (
    <div className={styles.view} data-picks={box ? '' : undefined}>
      <div
        ref={list} className={styles.list} tabIndex={0} role="group" aria-label={diff.path} data-split={split || undefined} data-wrap={wrap || undefined}
        style={{ '--width': `${width}px` } as CSSProperties} onPointerDown={startPick} onPointerOver={hover} onPointerLeave={() => setHovered(-1)}
        onWheel={(event) => {
          if (split && !wrap && event.deltaX !== 0) shift.current?.scrollBy({ left: event.deltaX })
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || event.key !== 'Enter') return
          // Else the key goes on into the box it opens, as an empty line.
          event.preventDefault()
          openPick()
        }}
      >
        <div className={styles.all} style={{ height: total, ...(!wrap && !split && { minWidth: `max(100%, calc(${columns}ch + 90px))` }) }}>
          <div className={styles.shown} style={{ transform: `translateY(${shown[0]?.start ?? 0}px)` }}>
            {shown.map(({ index, key }) => {
              const item = items[index]!
              return <div key={key} data-index={index} ref={measured(item) ? virtual.measureElement : undefined}>{content(item, places.rowAt[index]!)}</div>
            })}
          </div>
        </div>
      </div>
      {split && !wrap && columns * 7.3 > width / 2 - 90 && (
        <div ref={shift} className={styles.shift} onScroll={(event) => list.current!.style.setProperty('--shift', String(event.currentTarget.scrollLeft))}>
          <div style={{ width: `calc(100% + ${columns}ch + 90px - ${width / 2}px)` }} />
        </div>
      )}
    </div>
  )
}

function CellCode({ cell, no, diff, sides, mates, spaces }: { cell: Cell; no: number; diff: FileDiff; sides: Sides; mates: ReadonlyMap<number, number>; spaces: boolean }) {
  const colours = cell.kind === 'removed' ? sides.old?.line(cell.no, cell.text.length) : sides.new?.line(no, cell.text.length)
  const mate = cell.at >= 0 ? mates.get(cell.at) : undefined
  return <Code text={cell.text} colours={colours ?? NO_COLOURS} changed={mate === undefined ? NO_COLOURS : wordsOf(diff, cell, mate)} spaces={spaces} />
}
const NO_COLOURS: readonly never[] = []

/** The changed words of a pair of lines, worked out when one of them is first drawn. */
const known = new WeakMap<FileDiff['lines'], Map<number, Ranges>>()
function wordsOf({ lines }: FileDiff, { at, kind }: Cell, mate: number): Ranges {
  let ranges = known.get(lines)
  if (!ranges) known.set(lines, (ranges = new Map()))
  const have = ranges.get(at)
  if (have) return have
  const [before, after] = kind === 'removed' ? [at, mate] : [mate, at]
  const [old, now] = changedWords(lines[before]!.text, lines[after]!.text) ?? [NO_COLOURS, NO_COLOURS]
  ranges.set(before, old).set(after, now)
  return ranges.get(at)!
}

function AuthorMark({ diff, cell }: { diff: FileDiff; cell: Cell }) {
  const author = cell.kind === 'added' ? (diff.marks?.[cell.at] ?? -1) : -1
  if (author < 0 || !diff.authors[author]) return null
  return <i className={styles.author} style={{ '--author': `var(--lane${author % 4})` } as CSSProperties} data-tip={t('diff.ai_line', { agent: diff.authors[author].title })} />
}

function GapRow({ gap: { count, hint }, canOpen, open }: { gap: Extract<Row, { kind: 'gap' }>; canOpen: boolean; open: (to: 'top' | 'bottom' | 'all') => void }) {
  return (
    <div className={styles.gap}>
      {canOpen && count !== null && count > MORE && (
        <>
          <button type="button" aria-label={t('diff.show_below')} data-tip={t('diff.show_below')} onClick={() => open('top')}><Icon name="arrow-down" size={12} /></button>
          <button type="button" aria-label={t('diff.show_above')} data-tip={t('diff.show_above')} onClick={() => open('bottom')}><Icon name="arrow-up" size={12} /></button>
        </>
      )}
      <button type="button" disabled={!canOpen} onClick={() => open('all')}>{count === null ? t('diff.more_lines') : t('diff.unchanged', { n: count })}</button>
      <span className={`${styles.hint} cut`}>{hint}</span>
    </div>
  )
}

/** The menu items for how diffs are shown. */
export function DiffOptions() {
  const { split, wrap, spaces } = usePrefs((prefs) => prefs.diff)
  return (
    <>
      <MenuItem checked={split} keepOpen onClick={() => void setPrefs({ diff: { split: !split } })}>{t('diff.split')}</MenuItem>
      <MenuItem checked={wrap} keepOpen onClick={() => void setPrefs({ diff: { wrap: !wrap } })}>{t('diff.wrap')}</MenuItem>
      <MenuItem checked={spaces} keepOpen onClick={() => void setPrefs({ diff: { spaces: !spaces } })}>{t('diff.whitespace')}</MenuItem>
    </>
  )
}

const newCell = (row: Row): Cell | null => (row.kind === 'line' && row.cell.kind !== 'removed' ? row.cell : row.kind === 'pair' ? row.right : null)
const blockOf = (row: Row | undefined): number => (row?.kind === 'line' || row?.kind === 'pair' ? row.block : -1)

function keyOf(item: Item, i: number): string {
  if (item.kind === 'line') return `${item.cell.kind === 'removed' ? 'o' : 'n'}${item.cell.no}`
  if (item.kind === 'pair') return `${item.left?.no ?? ''}:${item.right?.no ?? ''}`
  return item.kind === 'meta' ? `m${i}` : `${item.kind} ${item.id}`
}

/** What a note on some rows is about: removed lines have no place in the new file, so it goes to the line before them. */
function pickOf(rows: readonly Row[], from: number, to: number): Pick | null {
  const cells = rows.slice(from, to + 1).map(newCell).filter((cell) => cell !== null)
  const last = cells.at(-1) ?? rows.slice(0, from).map(newCell).findLast((cell) => cell !== null)
  const changed = pickedIn(rows.slice(from, to + 1))
  if (!last && !changed) return null
  return { line: last?.no ?? 1, start: cells.length > 1 ? cells[0]!.no : null, anchor: last?.text ?? '', changed }
}

/** The whole file, asked for once the diff is on screen; undefined until it is known, null when there is none to show. */
function useFile({ stamp }: FileDiff, load: (() => Promise<string[] | null>) | undefined): readonly string[] | null | undefined {
  const [file, setFile] = useState<{ stamp: string; lines: string[] | null } | null>(null)
  const latest = useRef(load)
  useLayoutEffect(() => void (latest.current = load))
  useEffect(() => {
    if (!latest.current) return
    let gone = false
    latest.current().then((lines) => !gone && setFile({ stamp, lines }), () => !gone && setFile({ stamp, lines: null }))
    return () => void (gone = true)
  }, [stamp])
  return load ? (file?.stamp === stamp ? file.lines : undefined) : null
}

function useWidth(element: { current: HTMLElement | null }): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const watch = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)))
    setWidth(element.current!.clientWidth)
    watch.observe(element.current!)
    return () => watch.disconnect()
  }, [element])
  return width
}
