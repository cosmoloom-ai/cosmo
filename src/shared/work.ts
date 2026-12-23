import type { AgentKind } from '../core/providers'
import type { MissionBrief } from './missions'

/** What the window shows of an agent session wherever sessions are listed. */
export interface Work {
  /** The workspace it belongs to. */
  root: string
  id: string
  title: string
  agent: AgentKind
  /** Its part in a crew; empty for a single agent. */
  role: string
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
  /** The sessions it started, and theirs. */
  helpers: Work[]
  /** It is a mission and no session: `id` is the mission's, and `helpers` are those who work on it now. */
  mission?: MissionBrief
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

/** Who waits for the user, everybody once: a mission only when it asks something itself, not for a session of its that waits. */
export const whoWaits = (work: readonly Work[]): Work[] => flat(work).filter(({ status, mission }) => status === 'waiting' && (!mission || mission.asks !== null))

/** What a tool does, by the names agents give their tools. */
export function toolKind(tool: string | null): 'run' | 'edit' | 'web' | 'tool' {
  const name = (tool ?? '').toLowerCase()
  if (/^(bash|shell|exec|terminal|powershell|run_|execute)/.test(name)) return 'run'
  if (/^(edit|write|multiedit|notebookedit|apply_patch|patch|replace|create)/.test(name)) return 'edit'
  return /^web|fetch$|search$/.test(name) ? 'web' : 'tool'
}
