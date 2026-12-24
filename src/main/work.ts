import { existsSync } from 'node:fs'
import { Level } from '../core/attention'
import type { InboxItem } from '../core/inbox'
import { type RunInfo, RunState } from '../core/orchestrator'
import { askItem } from '../core/session'
import { inside } from '../core/util/paths'
import { type Ask, type Work, WORK_GROUPS, type WorkGroup, type WorkStatus } from '../shared/work'

/** How urgent a session is, as the window shows it. */
export const STATUS: Record<Level, WorkStatus> = { needs_you: 'waiting', working: 'working', unseen: 'unseen', error: 'error', done: 'done', idle: 'idle' }

/** An open Inbox item as something to answer; reports and failures are only read. */
export function askOf(item: InboxItem): Ask | null {
  if (item.kind !== 'question' && item.kind !== 'approval') return null
  if (item.permission) {
    const [tool = ''] = item.title.split(': ')
    return { item: item.id, kind: 'permission', tool, text: item.body, command: null, options: [] }
  }
  const card = askItem(item.id, item.body, item.kind === 'approval')
  if (card.type !== 'ask') return null
  return { item: item.id, kind: item.kind, tool: null, text: card.text, command: card.command, options: card.options }
}

/** What `workList` has to know about the sessions of a workspace. */
interface WorkSource {
  root: string
  runs: readonly RunInfo[]
  /** Its open Inbox items. */
  items: readonly InboxItem[]
  /** When a session came into its state (Unix seconds). */
  since(run: RunInfo): number
}

/** The sessions of a workspace with those they handed work to inside them, the one that changed last first. */
export function workList({ root, runs, items, since }: WorkSource, isThere: (folder: string) => boolean = existsSync): Work[] {
  const known = new Set(runs.map(({ id }) => id))
  const children = Map.groupBy(runs, (run) => (run.parent !== null && known.has(run.parent) ? run.parent : null))
  const asks = Map.groupBy(items, (item) => item.run_id)
  // A failure the user has not looked at yet.
  const failures = Map.groupBy(items.filter(({ kind }) => kind === 'error'), (item) => item.run_id)

  const build = (run: RunInfo): Work => {
    const helpers = (children.get(run.id) ?? []).map(build).sort(newest)
    const status = STATUS[Level.of(run)]
    const open = (asks.get(run.id) ?? []).map(askOf).filter((ask) => ask !== null).reverse()
    const failure = failures.get(run.id)?.at(-1)
    const own = failure && status === 'error' ? 'review' : groupOf(run, status, run.parent !== null && known.has(run.parent) ? null : root, isThere)
    return {
      root, id: run.id, title: run.title, agent: run.agent, role: run.role, status,
      // It is where the most urgent of them is: one that waits for a helper who asks is the user's turn.
      group: WORK_GROUPS[Math.min(WORK_GROUPS.indexOf(own), ...helpers.map(({ group }) => WORK_GROUPS.indexOf(group)))]!,
      now: status === 'waiting' && open[0] ? sentence(open[0]) : failure && status === 'error' ? lastLine(failure.body) : run.last_line,
      asks: open, branch: run.branch, cwd: run.cwd, since: since(run), live: RunState.isLive(run.state), helpers
    }
  }
  return (children.get(null) ?? []).map(build).sort(newest)
}

const newest = (a: Work, b: Work): number => b.since - a.since || (a.id < b.id ? 1 : -1)

/** Why it failed: the last line that says something; none when that is only the command it was started with. */
const lastLine = (body: string): string => body.split('\n').slice(body.includes('\n') ? 1 : 0).findLast((line) => /[\p{L}\p{N}]/u.test(line) && !line.startsWith('$ '))?.trim().replace(/^✕ /, '') ?? ''
const sentence = ({ tool, text, command }: Ask): string => (tool ? `${tool}: ${(command ?? text).split('\n', 1)[0]}` : text.split('\n', 1)[0]!)

/** `root`: the workspace; null for a helper, whose work the one that handed it over looks after. */
function groupOf(run: RunInfo, status: WorkStatus, root: string | null, isThere: (folder: string) => boolean): WorkGroup {
  if (status === 'waiting') return 'turn'
  if (status === 'working') return 'working'
  if (status === 'unseen') return 'review'
  if (root === null) return 'earlier'
  // A worktree that is still there has work that was neither merged nor thrown away.
  const hasOwnFolder = run.cwd !== '' && !inside(run.cwd, root) && isThere(run.cwd)
  return hasOwnFolder || (status === 'error' && run.state !== 'failed') ? 'review' : 'earlier'
}
