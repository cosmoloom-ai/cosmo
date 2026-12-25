import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Rect } from '../../../../core/diagrams/geometry'
import { isContainer } from '../../../../core/diagrams/graph'
import { Diagram, type Pos } from '../../../../core/diagrams/model'
import { t } from '../../../lib/i18n'
import * as actions from '../editor/actions'
import { toScreen } from '../model/view'
import type { Tools } from './canvas'
import styles from './canvas.module.css'

/** Notes and texts have lines of their own. */
const MULTILINE = new Set(['note', 'text'])

/** The name of a box or a line, written where it stands. */
export function LabelEditor({ tools: { board }, doc, id }: { tools: Tools; doc: Diagram; id: string }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const node = Diagram.node(doc, id)
  const label = (node ?? Diagram.edge(doc, id))?.label ?? ''
  const [text, setText] = useState(label)
  const isDone = useRef(false)
  const isFrame = node !== null && isContainer(node)

  // It follows the drawing while that moves or grows.
  useLayoutEffect(() => {
    const place = (): void => {
      const element = field.current
      const at = placeOf(board, id, isFrame)
      if (!element || !at) return
      const { zoom } = board.stage.view
      const p = toScreen(board.stage.view, at.p)
      Object.assign(element.style, {
        left: `${p.x}px`, top: `${p.y}px`, minWidth: `${Math.max(90, at.w * zoom)}px`, maxWidth: `${Math.max(220, at.w * zoom * 1.4)}px`, fontSize: `${Math.min(26, Math.max(12, 12.5 * zoom))}px`
      })
    }
    place()
    const stops = [board.onView(place), board.onDrawn(place)]
    return () => { for (const stop of stops) stop() }
  }, [board, id, isFrame])
  useEffect(() => {
    field.current?.focus({ preventScroll: true })
    field.current?.select()
  }, [])
  // Nothing from outside changes the box while its name is being written.
  useEffect(() => board.editor.hold(), [board])

  const finish = (keep: boolean, goesBack: boolean): void => {
    if (isDone.current) return
    isDone.current = true
    if (keep && text !== label) actions.rename(board, id, text)
    board.editor.edit(null)
    if (goesBack) board.stage.element.focus({ preventScroll: true })
  }
  return (
    <textarea
      ref={field} rows={1} value={text} spellCheck={false} aria-label={t('diagrams.label')} className={styles.label} data-testid="diagram-label" onChange={(event) => setText(event.target.value)} onBlur={() => finish(true, false)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing) return
        const isLineBreak = event.shiftKey && node && MULTILINE.has(node.type)
        if (event.key === 'Escape') finish(false, true)
        else if ((event.key === 'Enter' && !isLineBreak) || event.key === 'Tab') {
          event.preventDefault()
          finish(true, true)
        }
      }}
    />
  )
}

/** The middle of a title as it is drawn: other lines may stand above and below it. */
function titleOf(board: Tools['board'], id: string, isFrame: boolean): Pos | null {
  const lines = board.shown?.parts.find((part) => part.what === (isFrame ? 'frame' : 'box') && part.of === id)?.items.filter((item) => item.kind === 'text' && item.weight === 'bold') ?? []
  const [first, last] = [lines[0], lines.at(-1)]
  return first?.kind === 'text' && last?.kind === 'text' ? { x: first.x + first.w / 2, y: (first.y + last.y + last.size * 1.45) / 2 } : null
}

/** Where a name stands, and how much room it has. */
function placeOf(board: Tools['board'], id: string, isFrame: boolean): { p: Pos; w: number } | null {
  const r = board.rectOf(id)
  const title = titleOf(board, id, isFrame)
  if (r) return isFrame ? { p: { x: r.x + r.w / 2, y: title?.y ?? r.y + 18 }, w: r.w - 40 } : { p: title ?? Rect.center(r), w: r.w - 16 }
  const route = board.routeOf(id)
  const p = route && (route.label_at ?? route.pts[Math.floor(route.pts.length / 2)])
  return p ? { p, w: 100 } : null
}
