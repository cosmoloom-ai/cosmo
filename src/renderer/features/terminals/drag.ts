import { type PointerEvent, useRef, useState } from 'react'
import { Pane } from '../../../core/panes'
import type { TerminalTab } from '../../../shared/terminals'
import { attempt } from '../../kit/toasts'
import { api } from '../../lib/ipc'
import { arrange, movePane, type Side, sideOf } from './actions'
import { activate, tabOf } from './place'

/** Something is dragged once the pointer went this far. */
const FAR = 5
/** Nearer to an edge of a pane than this share of it: beside it; else: the two trade places. */
const EDGE = 0.28

/** Where it would go: beside a pane, in its place (`middle`), or between two tabs. */
export type Over = { pane: string; side: Side | 'middle' } | { before: number }
/** `split`: a tab with several panes, which can only go to another place in the strip. */
export type Dragged = 'pane' | 'tab' | 'split'
export interface Drag {
  /** The pane that moves, or the first one of a tab. */
  id: string
  label: string
  x: number
  y: number
  over: Over | null
}

function overAt(x: number, y: number, id: string, onlyTabs: boolean): Over | null {
  const under = document.elementFromPoint(x, y)
  const strip = under?.closest('[data-strip]')
  if (strip) {
    const tabs = [...strip.querySelectorAll('[role="tab"]')]
    const next = tabs.findIndex((tab) => {
      const box = tab.getBoundingClientRect()
      return x < box.left + box.width / 2
    })
    return { before: next < 0 ? tabs.length : next }
  }
  const pane = onlyTabs ? null : under?.closest<HTMLElement>('[data-pane]')
  if (!pane || pane.dataset.pane === id) return null
  const box = pane.getBoundingClientRect()
  const [across, down] = [(x - box.left) / box.width, (y - box.top) / box.height]
  const nearest = ([['left', across], ['right', 1 - across], ['up', down], ['down', 1 - down]] as [Side, number][]).sort((a, b) => a[1] - b[1])[0]!
  return { pane: pane.dataset.pane!, side: nearest[1] < EDGE ? nearest[0] : 'middle' }
}

/** Puts what was dragged where it was let go. */
function drop(root: string, tabs: readonly TerminalTab[], id: string, what: Dragged, over: Over): void {
  const from = tabOf(tabs, id)
  if (!from) return
  if ('before' in over) {
    const alone = Pane.terminals(from).length === 1
    const at = tabs.indexOf(from)
    void attempt(async () => {
      if (what === 'pane' && !alone) {
        await api.terminals.movePane(root, id, null)
        await api.terminals.moveTab(root, id, over.before)
      } else await api.terminals.moveTab(root, id, over.before > at ? over.before - 1 : over.before)
      activate(root, id)
    })
  } else if (over.side !== 'middle') void movePane(root, id, sideOf(over.pane, over.side))
  else if (Pane.contains(from, over.pane)) arrange(root, id, { kind: 'swap', with: over.pane })
  else void movePane(root, id, sideOf(over.pane, 'right'))
}

type Start = (event: PointerEvent<HTMLElement>, id: string, label: string, what: Dragged) => void

/** Dragging a tab, or a pane by its head. A press that goes nowhere stays a click. */
export function useDrag(root: string, tabs: readonly TerminalTab[]): { drag: Drag | null; start: Start } {
  const [drag, setDrag] = useState<Drag | null>(null)
  const latest = useRef(tabs)
  latest.current = tabs
  const start: Start = (event, id, label, what) => {
    if (event.button !== 0 || (event.target as Element).closest('button, input')) return
    const handle = event.currentTarget
    const [x, y] = [event.clientX, event.clientY]
    let now: Drag | null = null
    const move = (moved: globalThis.PointerEvent): void => {
      if (!now && Math.hypot(moved.clientX - x, moved.clientY - y) < FAR) return
      if (!now) handle.setPointerCapture(event.pointerId)
      now = { id, label, x: moved.clientX, y: moved.clientY, over: overAt(moved.clientX, moved.clientY, id, what === 'split') }
      setDrag(now)
    }
    const end = (dropped: boolean): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', escape, true)
      setDrag(null)
      if (dropped && now?.over) drop(root, latest.current, id, what, now.over)
    }
    const up = (): void => end(true)
    const cancel = (): void => end(false)
    const escape = (pressed: KeyboardEvent): void => {
      if (pressed.key !== 'Escape' || !now) return
      pressed.stopPropagation()
      cancel()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', escape, true)
  }
  return { drag, start }
}
