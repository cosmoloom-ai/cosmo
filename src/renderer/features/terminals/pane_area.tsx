import { type CSSProperties, type ReactNode, useRef, useState } from 'react'
import { Pane, type Rect } from '../../../core/panes'
import type { TerminalTab } from '../../../shared/terminals'
import { Grip } from '../../kit/split'
import { t } from '../../lib/i18n'
import { arrange } from './actions'
import type { Drag } from './drag'
import styles from './page.module.css'

const WHOLE: Rect = { x: 0, y: 0, w: 100, h: 100 }
const box = ({ x, y, w, h }: Rect): CSSProperties => ({ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` })

interface Divider {
  /** The split it is in, and the part before it. */
  path: number[]
  index: number
  axis: 'row' | 'column'
  at: Rect
}

/** The lines between the parts of a layout that fills `rect`. */
function dividers(pane: Pane, rect: Rect, path: number[] = []): Divider[] {
  if ('terminal' in pane.node) return []
  const { axis, children } = pane.node.split
  const sum = children.reduce((all, { weight }) => all + weight, 0)
  let from = axis === 'row' ? rect.x : rect.y
  return children.flatMap((child, index) => {
    const length = ((axis === 'row' ? rect.w : rect.h) * child.weight) / sum
    const part = axis === 'row' ? { ...rect, x: from, w: length } : { ...rect, y: from, h: length }
    from += length
    const line: Divider[] = index === children.length - 1 ? [] : [{ path, index, axis, at: axis === 'row' ? { ...rect, x: from, w: 0 } : { ...rect, y: from, h: 0 } }]
    return [...line, ...dividers(child, part, [...path, index])]
  })
}

interface AreaProps {
  root: string
  tab: TerminalTab
  /** This pane fills the area; the others are not shown. */
  zoomed: string | null
  drag: Drag | null
  /** A pane with its head. */
  pane: (id: string) => ReactNode
}

/** The panes of a tab beside each other. They keep their place in the page's tree when the layout changes, so no terminal is made anew. */
export function PaneArea({ root, tab, zoomed, drag, pane }: AreaProps) {
  const area = useRef<HTMLDivElement>(null)
  /** The layout while a line is dragged. */
  const [moving, setMoving] = useState<Pane | null>(null)
  const shown = moving ?? tab
  const lead = Pane.terminals(tab)[0]!
  const places = zoomed ? ([[zoomed, WHOLE]] as [string, Rect][]) : Pane.rects(shown, WHOLE)

  const moved = ({ path, index, axis }: Divider, delta: number): Pane => {
    const next = structuredClone(tab)
    const split = path.reduce<Rect>((rect, child, depth) => partOf(tab, path.slice(0, depth), child, rect), WHOLE)
    const { width, height } = area.current!.getBoundingClientRect()
    const length = (axis === 'row' ? (width * split.w) : (height * split.h)) / 100
    Pane.resize(next, path, index, delta / length)
    return next
  }
  const latest = useRef<Pane | null>(null)
  const over = drag?.over && 'pane' in drag.over ? drag.over : null
  const target = over && places.find(([id]) => id === over.pane)?.[1]
  return (
    <div ref={area} className={styles.area}>
      {places.sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, rect]) => <section key={id} data-pane={id} className={styles.pane} style={box(rect)}>{pane(id)}</section>)}
      {!zoomed && dividers(shown, WHOLE).map((line) => (
        <div key={`${line.path.join()} ${line.index}`} className={styles.divider} style={box(line.at)} data-axis={line.axis}>
          <Grip
            orientation={line.axis === 'row' ? 'vertical' : 'horizontal'} label={t('term.equalize')}
            onDrag={(delta) => setMoving((latest.current = moved(line, delta)))}
            onEnd={() => {
              const split = latest.current && Pane.at(latest.current, line.path)
              if (split && 'split' in split.node) arrange(root, lead, { kind: 'shares', path: line.path, shares: split.node.split.children.map(({ weight }) => weight) })
              latest.current = null
              // Until the new layout is here the panes stay where they were left.
              setTimeout(() => setMoving(null), 80)
            }}
            onDoubleClick={() => arrange(root, lead, { kind: 'equalize', path: line.path })}
          />
        </div>
      ))}
      {over && target && <div className={styles.target} style={box(half(target, over.side))} />}
    </div>
  )
}

/** The rectangle of child `index` of the split at `path`, whose own is `rect`. */
function partOf(tab: Pane, path: number[], index: number, rect: Rect): Rect {
  const { axis, children } = (Pane.at(tab, path)!.node as Extract<Pane['node'], { split: unknown }>).split
  const sum = children.reduce((all, { weight }) => all + weight, 0)
  const share = children[index]!.weight / sum
  // Only its size matters here.
  return axis === 'row' ? { ...rect, w: rect.w * share } : { ...rect, h: rect.h * share }
}

function half({ x, y, w, h }: Rect, side: string): Rect {
  switch (side) {
    case 'left': return { x, y, w: w / 2, h }
    case 'right': return { x: x + w / 2, y, w: w / 2, h }
    case 'up': return { x, y, w, h: h / 2 }
    case 'down': return { x, y: y + h / 2, w, h: h / 2 }
    default: return { x, y, w, h }
  }
}
