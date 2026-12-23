import type { TerminalInfo } from './terminals'

/** A terminal of an open project to go to. */
export interface JumpShell {
  root: string
  shell: TerminalInfo
}

/** A checkout of an open project to go to. */
export interface JumpTree {
  root: string
  /** The project's folder name. */
  project: string
  path: string
  name: string
  branch: string | null
  is_main: boolean
  /** Unix seconds: when somebody last went there; 0: never. */
  focused_at: number
  pull: number | null
}
