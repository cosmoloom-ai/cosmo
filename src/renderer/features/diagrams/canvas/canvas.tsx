import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react'
import type { DiagramNote } from '../../../../shared/diagrams'
import { t, useLocale } from '../../../lib/i18n'
import { useNav } from '../../../lib/nav'
import { currentTheme, onTheme } from '../../../lib/theme'
import { Board } from '../editor/board'
import type { Editor } from '../editor/editor'
import { Gestures, type Host } from '../editor/gestures'
import { type KeyHost, pressKey } from '../editor/keys'
import type { Room } from '../model/view'
import { lookOf } from '../paint/look'
import styles from './canvas.module.css'

/** What draws a diagram, and what turns the hand's moves into changes. */
export interface Tools {
  board: Board
  gestures: Gestures
}

/** Keys that a button uses itself. */
const OF_BUTTONS = new Set(['Enter', ' ', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

/** Whether a key is meant for the drawing: nothing is written, no menu and no dialog is open, and the focus is on this page. */
function isMeantForIt(event: KeyboardEvent, canvas: HTMLCanvasElement): boolean {
  if (event.defaultPrevented) return false
  if (event.target === canvas) return true
  // Settings and the like lie over the page, which is still there.
  if (useNav.getState().overlay) return false
  const target = event.target as HTMLElement
  if (document.querySelector('dialog[open], [popover="auto"]:popover-open') || target.closest('input, textarea, select, [contenteditable]')) return false
  if (target === document.body) return true
  return canvas.closest('main')?.contains(target) === true && !OF_BUTTONS.has(event.key)
}

interface CanvasProps {
  editor: Editor
  notes: readonly DiagramNote[]
  host: Host & KeyHost
  room: Room
  onReady: (tools: Tools | null) => void
  label: string
  onMenu: (event: MouseEvent) => void
  children?: ReactNode
}

/** The drawing itself. Everything on it is painted; what the keyboard and a screen reader need is said by the selection's label. */
export function Canvas({ editor, notes, host, room, onReady, label, onMenu, children }: CanvasProps) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const tools = useRef<Tools | null>(null)
  const latest = useRef(host)
  latest.current = host

  useEffect(() => {
    const board = new Board(canvas.current!, editor, lookOf(currentTheme()))
    board.room = room
    const gestures = new Gestures(canvas.current!, board, {
      newNote: (on) => latest.current.newNote(on), openNote: (id) => latest.current.openNote(id)
    })
    board.onDrawn(() => gestures.refresh())
    // The places for pulling a line keep their distance on the screen.
    board.onView(() => {
      gestures.refresh()
      const { x, y, zoom } = board.stage.view
      // For who looks at the page from outside: where the drawing is.
      canvas.current!.dataset.view = `${x} ${y} ${zoom}`
    })
    tools.current = { board, gestures }
    const observer = new ResizeObserver(([entry]) => board.resize({ w: entry!.contentRect.width, h: entry!.contentRect.height }, devicePixelRatio))
    observer.observe(box.current!)
    const stop = onTheme(() => board.setLook(lookOf(currentTheme())))
    onReady(tools.current)
    canvas.current!.focus({ preventScroll: true })
    return () => {
      onReady(null)
      observer.disconnect()
      stop()
      gestures.dispose()
      board.dispose()
      tools.current = null
    }
    // The room is kept up to date below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, onReady])

  useEffect(() => {
    if (tools.current) tools.current.board.room = room
  }, [room])
  useEffect(() => tools.current?.gestures.setNotes(notes), [notes])
  const locale = useLocale()
  useEffect(() => tools.current?.board.refresh(), [locale])

  // The keys work wherever the keyboard is on the page: a click on a tool, or a menu that closed, does not switch them off.
  useEffect(() => {
    const down = (event: KeyboardEvent): void => {
      if (!tools.current || event.isComposing || !isMeantForIt(event, canvas.current!)) return
      const { board, gestures } = tools.current
      if (event.key === ' ') gestures.setSpace(true)
      else if (!pressKey(event, board, gestures, latest.current)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const up = (event: KeyboardEvent): void => {
      if (event.key === ' ') tools.current?.gestures.setSpace(false)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])
  return (
    <div ref={box} className={styles.view}>
      <canvas
        ref={canvas} className={styles.canvas} tabIndex={0} role="application" aria-label={label} aria-roledescription={t('diagrams.canvas')} data-testid="diagram-canvas"
        onContextMenu={onMenu}
      />
      {children}
    </div>
  )
}
