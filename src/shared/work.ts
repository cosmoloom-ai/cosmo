import type { AgentKind } from '../core/providers'
import type { Spent } from '../core/session/usage_ledger'

/** What the window shows of an agent session wherever sessions are listed. */
export interface Work {
  /** The workspace it belongs to. */
  root: string
  id: string
  title: string
  agent: AgentKind
  /** What it is in the team of the session that handed it its work. */
  role: string | null
  status: WorkStatus
  group: WorkGroup
  /** What it does, asks or did, in one line; empty when there is nothing to say. */
  now: string
  /** What it waits for the user with, oldest first. */
  asks: Ask[]
  branch: string | null
  cwd: string
  /** Unix seconds: when it came into this state. */
  since: number
  /** Its agent's program runs. */
  live: boolean
  /** The sessions its agent handed work to. */
  helpers: Work[]
}

/** What the work of one agent took so far. */
export interface HelperCost {
  id: string
  model: string
  /** Unix seconds; `started` 0: it waits for its turn. */
  started: number
  ended: number | null
  /** The titles of what has to be done before it begins. */
  after: string[]
  /** null: there is no record that Cosmo can read. */
  spent: Spent | null
}

export type WorkStatus = 'working' | 'waiting' | 'unseen' | 'done' | 'idle' | 'error'

/** `turn`: it waits for the user · `review`: its work is there to be looked at and merged · `earlier`: nothing to do. */
export type WorkGroup = 'turn' | 'working' | 'review' | 'earlier'
export const WORK_GROUPS: readonly WorkGroup[] = ['turn', 'working', 'review', 'earlier']

/** Something only the user can answer. */
export interface Ask {
  /** Its Inbox item: the answer goes there, and settles the card in the chat too. */
  item: string
  /** `permission`: the agent's own request to use a tool · `approval`: yes or no · `question`: words. */
  kind: 'permission' | 'approval' | 'question'
  /** The tool a permission is for. */
  tool: string | null
  /** The question; for a permission what the tool would do (the command, the file). */
  text: string
  /** The command an approval is about. */
  command: string | null
  /** Answers to pick from. */
  options: string[]
}

/** Every session of a list, helpers included. */
export const flat = (work: readonly Work[]): Work[] => work.flatMap((one) => [one, ...flat(one.helpers)])

/** The session the one row of a task speaks for and opens: the task's own, unless another that works for it waits for the user or failed. */
export function speaker(work: Work): Work {
  const all = flat([work])
  return all.find(({ status }) => status === 'waiting') ?? all.find(({ status, group }) => status === 'error' && group === 'review') ?? work
}

/** Who waits for the user. */
export const whoWaits = (work: readonly Work[]): Work[] => flat(work).filter(({ status }) => status === 'waiting')

/** What a tool does, by the names agents give their tools. */
export function toolKind(tool: string | null): 'run' | 'edit' | 'web' | 'tool' {
  const name = (tool ?? '').toLowerCase()
  if (/^(bash|shell|exec|terminal|powershell|run_|execute)/.test(name)) return 'run'
  if (/^(edit|write|multiedit|notebookedit|apply_patch|patch|replace|create)/.test(name)) return 'edit'
  return /^web|fetch$|search$/.test(name) ? 'web' : 'tool'
}
