import type { AgentKind, Permission } from '../core/providers'
import type { AgentChoice } from './agents'
import type { SessionKey } from './session'

/**
 * Whom a message is written to: a session, or an agent that does not run yet. Then `id` only names the draft, and `agent` and `cwd` say
 * whose commands and which folder's files are offered.
 */
export interface Recipient extends SessionKey {
  agent?: AgentKind
  cwd?: string
}

/** Where a new session works. */
export type LaunchPlace =
  /** A worktree of its own; its branch starts from `base`, or from the commit the project's own folder is at. */
  | { kind: 'new'; base: string | null }
  /** The project's own folder. */
  | { kind: 'here' }
  /** A worktree that is there. */
  | { kind: 'tree'; path: string }
  /** The branch of a pull request, in a worktree that is made for it. */
  | { kind: 'pull'; number: number }
  /** A folder of another computer. */
  | { kind: 'machine'; id: string; folder: string }

/** What the New task window starts. */
export interface LaunchOrder {
  title: string
  /** The first message; may be empty. */
  prompt: string
  /** Each works on its own at the same thing. */
  agents: AgentChoice[]
  access: Permission
  /** Whom its agent may divide the work among; null: nobody. */
  team: string | null
  place: LaunchPlace
  /** The address of the issue it is for. */
  link: string | null
}

export interface Machine {
  id: string
  name: string
}

/** What there is to choose from when it opens. */
export interface LaunchFacts {
  /** Without git everything runs in the project's own folder. */
  git: boolean
  /** The branch of the project's own folder; null: a commit without one. */
  branch: string | null
  machines: Machine[]
}

export interface IssueRow {
  id: string
  kind: 'issue' | 'pull'
  /** `#42`, `ENG-7`. */
  label: string
  title: string
}

/** The open issues and pull requests of one service. */
export interface IssueSource {
  id: string
  name: string
  /** Where it is read, and what it is called there. */
  cwd: string
  source: string
  /** null: they are on their way. */
  rows: IssueRow[] | null
  /** Why there are none. */
  error: string | null
  /** The service nobody is signed in to, which is why. */
  signIn: string | null
}
