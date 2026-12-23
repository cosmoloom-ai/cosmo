import { memo, type ReactNode } from 'react'
import { cx } from '../../kit/cx'
import type { Colour } from './colours'
import styles from './diff.module.css'
import type { Cell } from './rows'
import type { Ranges } from './words'

/** A piece of a line with one look. */
interface Piece {
  text: string
  className: string
  changed: boolean
}

/** Cuts a line where a colour or a changed word starts or ends. */
export function piecesOf(text: string, colours: readonly Colour[], changed: Ranges): Piece[] {
  const cuts = new Set([0, text.length])
  for (const [from, to] of [...colours, ...changed]) cuts.add(from).add(to)
  const at = [...cuts].filter((cut) => cut >= 0 && cut <= text.length).sort((a, b) => a - b)
  let [c, w] = [0, 0]
  return at.slice(0, -1).map((from, i) => {
    while (c < colours.length && colours[c]![1] <= from) c++
    while (w < changed.length && changed[w]![1] <= from) w++
    const colour = colours[c]
    return { text: text.slice(from, at[i + 1]), className: colour && colour[0] <= from ? colour[2] : '', changed: (changed[w]?.[0] ?? Infinity) <= from }
  })
}

const visible = (text: string): string => text.replaceAll(' ', '·').replaceAll('\t', '→\t')

/** The text of a line, coloured. Drawn again only when something in it differs. */
export const Code = memo(function Code({ text, colours, changed, spaces }: { text: string; colours: readonly Colour[]; changed: Ranges; spaces: boolean }) {
  if (colours.length === 0 && changed.length === 0) return <code className={styles.code}>{spaces ? visible(text) : text}</code>
  return (
    <code className={styles.code}>
      {piecesOf(text, colours, changed).map(({ text: piece, className, changed: isChanged }, i) => {
        const shown = spaces ? visible(piece) : piece
        return isChanged ? <mark key={i} className={className || undefined}>{shown}</mark> : className ? <span key={i} className={className}>{shown}</span> : shown
      })}
    </code>
  )
})

const SIGNS = { added: '+', removed: '−', context: '' } as const
const LOOKS = { added: styles.added, removed: styles.removed, context: undefined } as const
export const lookOf = (cell: Cell | null): string | undefined => (cell ? LOOKS[cell.kind] : styles.missing)

/** A line's number, sign and text. A removed line has no number: there is only one column for them. */
export function CellView({ cell, numbered, children }: { cell: Cell; numbered: boolean; children: ReactNode }) {
  return (
    <>
      <span className={styles.no}>{numbered ? cell.no : ''}</span>
      <span className={styles.sign} aria-hidden>{SIGNS[cell.kind]}</span>
      {children}
    </>
  )
}

export const lineClass = (look: string | undefined, picked: boolean, current: boolean): string => cx(styles.line, look, picked && styles.picked, current && styles.current)
