import { MAC } from '../../../lib/commands'
import * as actions from './actions'
import type { Board } from './board'
import type { Gestures } from './gestures'
import type { Tool } from './editor'

const TOOLS: Record<string, Tool> = { v: 'select', h: 'hand', c: 'connect', m: 'note' }
const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const ALIGN: Record<string, 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'> = { KeyA: 'left', KeyH: 'center', KeyD: 'right', KeyW: 'top', KeyV: 'middle', KeyS: 'bottom' }

export interface KeyHost {
  /** Opens the list of what can be added. */
  palette(): void
  inspector(): void
  ask(): void
  keys(): void
  /** Escape with nothing to give up on the canvas; false: it is not used. */
  escape(): boolean
}

/** What of a key press is looked at: the page's own and the one of a component have it. */
type Press = Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>

/** The keys of the canvas; true when one was used. Letters are read by what they write, so other keyboard layouts work. */
export function pressKey(event: Press, board: Board, gestures: Gestures, host: KeyHost): boolean {
  const { editor } = board
  const { nodes, edges, tool } = editor.state
  const mod = MAC ? event.metaKey : event.ctrlKey
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  const has = nodes.length + edges.length > 0
  const did = (run: () => unknown): true => {
    void run()
    return true
  }

  if (mod && !event.altKey) {
    switch (key) {
      case 'z':
        return did(() => (event.shiftKey ? editor.redo() : editor.undo()))
      case 'y':
        return did(() => editor.redo())
      case 'a':
        return did(() => actions.selectAll(board))
      case 'c':
        return did(() => actions.copySelected(board))
      case 'x':
        return did(() => actions.copySelected(board, true))
      case 'v':
        return did(() => actions.pasteCopied(board))
      case 'd':
        return did(() => actions.duplicateSelected(board))
      case 'g':
        return did(() => (event.shiftKey ? actions.ungroup(board) : actions.group(board)))
      case '+':
      case '=':
        return did(() => board.zoom(1.2))
      case '-':
        return did(() => board.zoom(1 / 1.2))
      case '0':
        return did(() => board.zoomTo(1))
      default:
        return false
    }
  }
  if (event.ctrlKey || event.metaKey) return false

  const arrow = ARROWS[event.key]
  if (event.altKey) {
    if (arrow) return did(() => actions.walk(board, ...arrow))
    if (event.shiftKey && (event.code === 'KeyH' || event.code === 'KeyV')) return did(() => actions.distribute(board, event.code === 'KeyH' ? 'x' : 'y'))
    const how = ALIGN[event.code]
    return how && !event.shiftKey && nodes.length > 1 ? did(() => actions.align(board, how)) : false
  }
  if (arrow) {
    if (gestures.linkFrom) return did(() => actions.walk(board, ...arrow))
    const far = event.shiftKey ? 10 : 1
    if (nodes.length || (edges.length && editor.state.doc?.kind === 'uml-sequence')) return did(() => actions.nudge(board, arrow[0] * far, arrow[1] * far))
    const { view } = board.stage
    return did(() => board.setView({ ...view, x: view.x - arrow[0] * 60, y: view.y - arrow[1] * 60 }))
  }
  // By place on the keyboard: `!` and `@` are elsewhere on others.
  if (event.shiftKey && event.code === 'Digit1') return did(() => board.fit())
  if (event.shiftKey && event.code === 'Digit2') return did(() => board.fit(has ? 'selection' : 'all'))

  switch (key) {
    case 'Escape':
      if (gestures.cancel()) return true
      if (tool !== 'select') return did(() => editor.setTool('select'))
      return has ? did(() => editor.select([])) : host.escape()
    case 'Enter': {
      const from = gestures.linkFrom
      if (from && nodes.length === 1 && nodes[0] !== from.id) return did(() => gestures.choose({ id: nodes[0]! }))
      const only = nodes.length + edges.length === 1 ? (nodes[0] ?? edges[0]!) : null
      return only ? did(() => editor.edit(only)) : false
    }
    case 'F2': {
      const only = nodes[0] ?? edges[0]
      return only ? did(() => editor.edit(only)) : false
    }
    case 'Tab':
      return has || gestures.linkFrom ? did(() => actions.step(board, event.shiftKey ? -1 : 1)) : false
    case 'Delete':
    case 'Backspace':
      return has ? did(() => actions.removeSelected(board)) : false
    case '+':
    case '=':
      return did(() => board.zoom(1.2))
    case '-':
      return did(() => board.zoom(1 / 1.2))
    case '0':
      return did(() => board.zoomTo(1))
    case 'a':
      return did(() => host.palette())
    case 'i':
      return did(() => host.inspector())
    case '/':
      return did(() => host.ask())
    case '?':
      return did(() => host.keys())
    default: {
      const next = event.shiftKey ? undefined : TOOLS[key]
      if (!next) return false
      // With a box selected, C starts a line there: arrows or Tab go to the other end, Enter connects.
      if (next === 'connect' && nodes.length === 1 && !gestures.linkFrom) return did(() => gestures.startLink({ id: nodes[0]! }))
      return did(() => editor.setTool(next === tool ? 'select' : next))
    }
  }
}
