import type { DiffLine } from '../../../core/git'
import type { Picked } from '../../../shared/review'

/** A line of one side, as it is drawn. */
export interface Cell {
  /** Its number on this side. */
  no: number
  kind: 'context' | 'added' | 'removed'
  text: string
  /** Its place in the diff; -1 for a line from between the hunks. */
  at: number
}

/** Lines that follow each other and changed: what is stepped through, staged and thrown away together. */
export interface Block {
  picked: Picked
  /** Its first and last row. */
  row: number
  last: number
}

export type Row =
  | { kind: 'line'; cell: Cell; block: number; first: boolean }
  | { kind: 'pair'; left: Cell | null; right: Cell | null; block: number; first: boolean }
  /** Unchanged lines that are not shown; `count` null: the rest of the file, of unknown length. */
  | { kind: 'gap'; id: string; from: number; count: number | null; offset: number; hint: string }
  | { kind: 'meta'; text: string }

export interface Rows {
  rows: Row[]
  blocks: Block[]
  /** The changed line across from another: by their places in the diff, both ways. */
  mates: Map<number, number>
}

/** How many more lines a gap shows: from its top, from its bottom. */
export type Opened = ReadonlyMap<string, readonly [top: number, bottom: number]>

interface Options {
  split: boolean
  opened: Opened
  /** The new side of the file, once it is there. */
  file: readonly string[] | null
  /** What lies after the last hunk can be had. */
  tail?: boolean
}

/** Of what git says about a file only its rights are news: that it is new, gone or moved is told elsewhere. */
const MODES = /^(old|new) mode /

/** A diff's lines as rows, side by side or below each other, with what was opened between the hunks. */
export function buildRows(lines: readonly DiffLine[], { split, opened, file, tail = true }: Options): Rows {
  const rows: Row[] = []
  const blocks: Block[] = []
  const mates = new Map<number, number>()
  /** The line after the last one shown: its new number, and how far old numbers are behind. */
  let next = 1
  let offset = 0

  const context = (no: number, text: string, at: number): void => {
    const right: Cell = { no, kind: 'context', text, at }
    rows.push(split ? { kind: 'pair', left: { ...right, no: no + offset }, right, block: -1, first: false } : { kind: 'line', cell: right, block: -1, first: false })
  }
  const gap = (to: number | null, hint: string): void => {
    const id = String(next)
    const [top, bottom] = opened.get(id) ?? [0, 0]
    const end = to ?? (file ? file.length + 1 : null)
    const count = end === null ? null : end - next
    if (count !== null && count <= 0) return
    const [head, tail] = !file || count === null ? [0, 0] : top + bottom >= count ? [count, 0] : [top, bottom]
    for (let i = 0; i < head; i++) context(next + i, file![next + i - 1] ?? '', -1)
    if (count === null || head + tail < count) rows.push({ kind: 'gap', id, from: next + head, count: count === null ? null : count - head - tail, offset, hint })
    for (let i = count! - tail; i < count!; i++) context(next + i, file![next + i - 1] ?? '', -1)
  }

  for (let at = 0; at < lines.length; ) {
    const line = lines[at]!
    if (line.kind === 'hunk') {
      const start = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line.text)
      if (start) {
        // A side without lines is counted from the line before.
        const [oldFrom, newFrom] = [Number(start[1]) + (start[2] === '0' ? 1 : 0), Number(start[3]) + (start[4] === '0' ? 1 : 0)]
        gap(newFrom, start[5]!)
        next = newFrom
        offset = oldFrom - newFrom
      }
      at++
    } else if (line.kind === 'context') {
      context(line.new_no!, line.text, at)
      next = line.new_no! + 1
      at++
    } else if (line.kind === 'meta') {
      if (MODES.test(line.text)) rows.push({ kind: 'meta', text: line.text })
      at++
    } else at = block(at)
  }
  if (tail && lines.some(({ kind }) => kind === 'hunk') && lines.at(-1)?.kind === 'context') gap(null, '')
  return { rows, blocks, mates }

  function block(start: number): number {
    const [removed, added]: [Cell[], Cell[]] = [[], []]
    const inOrder: Cell[] = []
    let at = start
    for (; at < lines.length; at++) {
      const { kind, text, old_no, new_no } = lines[at]!
      if (kind === 'meta' && text.startsWith('\\')) continue
      if (kind !== 'added' && kind !== 'removed') break
      const cell: Cell = { no: (kind === 'added' ? new_no : old_no)!, kind, text, at }
      ;(kind === 'added' ? added : removed).push(cell)
      inOrder.push(cell)
    }
    // Lines across from each other; where one side has far more of them, nothing says which belong together.
    if (removed.length > 0 && added.length > 0 && Math.max(removed.length, added.length) <= 3 * Math.min(removed.length, added.length)) {
      for (let i = 0; i < Math.min(removed.length, added.length); i++) mates.set(removed[i]!.at, added[i]!.at).set(added[i]!.at, removed[i]!.at)
    }
    const row = rows.length
    const id = blocks.length
    if (split) for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push({ kind: 'pair', left: removed[i] ?? null, right: added[i] ?? null, block: id, first: i === 0 })
    else inOrder.forEach((cell, i) => rows.push({ kind: 'line', cell, block: id, first: i === 0 }))
    const range = (cells: Cell[]): [number, number][] => (cells.length ? [[cells[0]!.no, cells.at(-1)!.no]] : [])
    blocks.push({ picked: { removed: range(removed), added: range(added) }, row, last: rows.length - 1 })
    if (added.length) next = added.at(-1)!.no + 1
    offset += removed.length - added.length
    return at
  }
}

/** The changed lines in some rows; null when there are none. */
export function pickedIn(rows: readonly Row[]): Picked | null {
  const cells = rows.flatMap((row) => (row.kind === 'line' ? [row.cell] : row.kind === 'pair' ? [row.left, row.right] : [])).filter((cell) => cell !== null)
  const ranges = (kind: Cell['kind']): [number, number][] => cells.filter((cell) => cell.kind === kind).map(({ no }) => [no, no])
  const picked = { removed: ranges('removed'), added: ranges('added') }
  return picked.removed.length + picked.added.length > 0 ? picked : null
}

/** Columns the longest line takes; a tab counts as four. */
export function widest(lines: readonly { text: string }[]): number {
  let most = 0
  for (const { text } of lines) {
    let columns = text.length
    if (columns + 3 * columns > most && text.includes('\t')) for (const c of text) if (c === '\t') columns += 3
    // Signs of East Asian scripts take two.
    if (2 * text.length > most && /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(text)) columns = 2 * text.length
    if (columns > most) most = columns
  }
  return most
}
