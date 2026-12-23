import type { SessionInfo } from '.'
import type { Command } from '../term/command'
import type { Edit } from '../term/terminal'
import type { Theme, VtOptions } from '../vt'
import type { ViewMessage } from '../vt/view'

/** What the app says to the background core and hears from it. A channel is a number the app gives a terminal or a wire it follows. */

/** Asked with an id, and answered with it. */
export type Ask =
  | { op: 'hello'; protocol: number; token: string }
  | { op: 'list' }
  /** Start a program and follow it. Bytes with it: the history it starts with. */
  | { op: 'spawn'; channel: number; key: string; meta: Record<string, unknown>; command: Command; cols: number; rows: number; options: VtOptions }
  /** Start a program on pipes and follow it (`Wire`). `passing`: how lines begin that are only pieces. */
  | { op: 'connect'; channel: number; key: string; meta: Record<string, unknown>; command: Command; passing: readonly string[] }
  /** End everything and stop. `idle`: only when nothing runs. */
  | { op: 'shutdown'; idle: boolean }

export interface Answers {
  hello: { version: string }
  list: SessionInfo[]
  spawn: { pid: number }
  connect: { pid: number }
  /** Whether it stops; the connection closes when everything has ended. */
  shutdown: boolean
}

/** Not answered. Input goes as `input` frames: a terminal's bytes, or one line for a wire. */
export type Order =
  | { op: 'attach'; channel: number; key: string }
  /** Follow a wire from the line after `number` on. */
  | { op: 'resume'; channel: number; key: string; number: number }
  /** What the lines of a wire up to `number` said is saved. */
  | { op: 'saved'; channel: number; number: number }
  | { op: 'detach'; channel: number }
  | { op: 'resize'; channel: number; cols: number; rows: number; cell: Cell }
  | { op: 'edit'; channel: number; what: Edit }
  | { op: 'kill'; key: string }
  | { op: 'forget'; key: string }
  | { op: 'theme'; theme: Theme }

/** The pixels of a character: width, height. */
export type Cell = readonly [number, number]

/**
 * What the core says. Output comes as `output` frames: of a terminal, its bytes and how many there were so far; of a wire, one line with
 * its side before it, and its number.
 */
export type Told =
  | { op: 'answer'; id: number; error?: string; data?: unknown }
  /** A terminal as it is; its bytes come with it. */
  | (Omit<Extract<ViewMessage, { kind: 'screen' }>, 'kind' | 'data'> & { op: 'screen'; channel: number; cell: Cell; quiet: number | null })
  | { op: 'size'; channel: number; cols: number; rows: number; cell: Cell }
  /** `said`: of a wire, the end of what its program said beside the conversation. */
  | { op: 'exit'; channel: number; success: boolean; said?: string }
  /** A wire: every line there was when the app came has been sent. */
  | { op: 'current'; channel: number }
  /** It has no such terminal. */
  | { op: 'gone'; channel: number }
