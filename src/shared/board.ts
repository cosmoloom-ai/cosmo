import type { StatusDef } from '../core/workspace_lanes'

/** A lane of the board: a status a worktree can have. */
export interface Lane extends StatusDef {
  /** It still has the name it came with, which is shown in the user's language. */
  usual: boolean
}
