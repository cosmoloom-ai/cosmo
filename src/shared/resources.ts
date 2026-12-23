import type { Owner } from './programs'

export interface Use {
  /** Share of all the computer's processors: 0 to 1. */
  cpu: number
  /** Bytes. */
  memory: number
}

/** A session's agent or a terminal, with everything it started. */
export interface ProgramUse extends Use {
  owner: Owner
  /** How deep it stands under the task that started it. */
  depth: number
  /** Processes counted. */
  processes: number
  /** What it runs that uses most, when that is another program than its own (`node`, `cargo`). */
  busiest: string | null
  /** The machine it works on: only its connection is counted here. */
  machine: string | null
  /** Its agent can stop and go on when the session is opened. */
  sleeps: boolean
  /** It is on screen: putting all to sleep leaves it alone. */
  shown: boolean
  /** Its share of the processors, the oldest first. */
  history: number[]
}

export interface WorkspaceUse extends Use {
  /** `''`: the floating terminals. */
  root: string
  programs: ProgramUse[]
}

export interface ResourcesNow {
  /** Cosmo with all it runs. */
  all: Use
  /** Cosmo itself. */
  app: Use
  computer: Use & { total: number }
  /** Of `all`, the oldest first. */
  history: Use[]
  /** The one that uses most memory first. */
  workspaces: WorkspaceUse[]
}

/** Seconds between two looks, and how many are kept. */
export const LOOK_SECS = 2
export const KEPT = 60
