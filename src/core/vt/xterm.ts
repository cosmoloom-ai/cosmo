import { createRequire } from 'node:module'
import type { Terminal } from '@xterm/headless'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Attributes } from './cells'
import { fixEmulator } from './fixes'
import { useCharWidths } from './widths'

const { Terminal: Headless } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless')

/**
 * The few parts of xterm Cosmo reads directly, because the public API is too slow for them (a cell object per character, a
 * timer per write) or lacks them. Everything that depends on xterm's inside is in this file and in `cells.ts`.
 */

/** One row: three numbers a column (character, foreground, background). */
export interface Line {
  readonly length: number
  readonly isWrapped: boolean
  /** Columns up to the last character. */
  getTrimmedLength(): number
  readonly _data: Uint32Array
  readonly _combined: Record<number, string>
  readonly _extendedAttrs: Record<number, Attributes['extended'] | undefined>
}

export interface Screen {
  readonly x: number
  readonly y: number
  /** Rows of history above the screen. */
  readonly ybase: number
  readonly savedX: number
  readonly savedY: number
  readonly savedCurAttrData: Attributes
  readonly scrollTop: number
  readonly scrollBottom: number
  readonly tabs: Record<number, boolean | undefined>
  readonly lines: { readonly length: number; get(row: number): Line | undefined }
}

interface Core {
  readonly buffers: { readonly normal: Screen; readonly alt: Screen; readonly active: Screen }
  readonly coreService: {
    readonly isCursorHidden: boolean
    readonly decPrivateModes: { readonly cursorStyle?: string; readonly cursorBlink?: boolean; readonly synchronizedOutput: boolean }
  }
  readonly coreMouseService: { readonly activeEncoding: string }
  readonly _inputHandler: { parse(data: Uint8Array): void; readonly _curAttrData: Attributes; readonly _parser: { reset(): void } }
  readonly _charsetService: { readonly glevel: number; readonly _charsets: (Record<string, string> | undefined)[] }
  readonly _oscLinkService: { getLinkData(id: number): { id?: string; uri: string } | undefined }
}

export interface Emulator {
  readonly terminal: Terminal
  readonly core: Core
}

export function createEmulator(cols: number, rows: number, scrollback: number): Emulator {
  const windowOptions = { pushTitle: true, popTitle: true, getWinSizeChars: true, getWinSizePixels: true, getCellSizePixels: true }
  const terminal = new Headless({ cols, rows, scrollback, allowProposedApi: true, logLevel: 'off', windowOptions })
  useCharWidths(terminal)
  fixEmulator(terminal)
  return { terminal, core: (terminal as unknown as { _core: Core })._core }
}

/** Have `emulator` read a program's output at once. Nothing a program writes may stop Cosmo: what xterm fails on is left out. */
export function parse({ core }: Emulator, bytes: Uint8Array): void {
  try {
    core._inputHandler.parse(bytes)
  } catch (e) {
    core._inputHandler._parser.reset()
    logWarn(`terminal: output not understood: ${reason(e)}`)
  }
}
