import type { Terminal } from '@xterm/xterm'
import type { placeholders } from '../../../../core/vt/kitty'

/** A row as the core reads it. */
type Row = Parameters<typeof placeholders>[0]

/** The few parts of xterm's inside the window needs; everything that depends on them is here. */
interface Core {
  readonly _renderService: { readonly dimensions: { readonly css: { readonly cell: { readonly width: number; readonly height: number } } } }
  readonly coreService: { isCursorInitialized: boolean }
  readonly buffers: { readonly active: { readonly lines: { get(row: number): Row | undefined } } }
}
const core = (terminal: Terminal): Core => (terminal as unknown as { _core: Core })._core

/** A character on screen in CSS pixels; zero before the first one is measured. */
export function cellSize(terminal: Terminal): readonly [width: number, height: number] {
  const { width, height } = core(terminal)._renderService.dimensions.css.cell
  return [width, height]
}
/** Its cursor is there before it first has the keyboard. */
export const showCursor = (terminal: Terminal): void => void (core(terminal).coreService.isCursorInitialized = true)
export const rowAt = (terminal: Terminal, y: number): Row | undefined => core(terminal).buffers.active.lines.get(y)
