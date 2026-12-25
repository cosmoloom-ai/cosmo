/**
 * What is said of a pull request that Cosmo follows. `quiet`: there is nothing to repair. `checks`: they still run. `settling`: somebody writes
 * comments. `working`: an agent repairs. `stuck`: an agent had what failed and changed nothing. The `wait_…` ones hold a repair up until the user did
 * something, or an agent in the folder is done. `unread`: the host could not be asked. `tries` and `failed`: it stopped.
 */
export type FollowWord =
  | 'looking' | 'quiet' | 'checks' | 'settling' | 'working' | 'stuck' | 'wait_agent' | 'wait_changes' | 'wait_push' | 'wait_checkout' | 'unread' | 'tries' | 'failed'

export interface FollowState {
  on: boolean
  /** Null: it was never turned on. */
  word: FollowWord | null
  /** Why, in the words of what went wrong. */
  detail: string
  /** How often an agent was asked, out of how many. */
  tries: number
  most: number
  /** The session that repairs it. */
  run: string | null
}

/** One in the list of all that a project follows. */
export interface FollowRow extends FollowState {
  cwd: string
  number: number
}
