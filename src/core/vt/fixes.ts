import type { IParser } from '@xterm/headless'

/** What the corrections need of xterm, headless or in a window. */
interface Internals {
  readonly buffer: { readonly x: number; readonly y: number }
  readonly _inputHandler: { _resetBufferLine(row: number): void }
}

/** Corrections of xterm's mistakes that a program's output runs into, for the core's screens and the window's alike. */
export function fixEmulator(terminal: { readonly parser: IParser; readonly cols: number; readonly rows: number; refresh?(start: number, end: number): void }): void {
  const core = (terminal as unknown as { _core: Internals })._core
  // Erasing up to the last cell of the screen fails: xterm looks at the row below it.
  terminal.parser.registerCsiHandler({ final: 'J' }, ([what]) => {
    if (what !== 1 || core.buffer.y !== terminal.rows - 1 || core.buffer.x < terminal.cols - 1) return false
    for (let row = 0; row < terminal.rows; row++) core._inputHandler._resetBufferLine(row)
    terminal.refresh?.(0, terminal.rows - 1)
    return true
  })
}
