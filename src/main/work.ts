import { existsSync } from 'node:fs'
import { Level } from '../core/attention'
import type { InboxItem } from '../core/inbox'
import { type RunInfo, RunState } from '../core/orchestrator'
import { askItem } from '../core/session'
import type { Mission } from '../core/missions'
import { inside } from '../core/util/paths'
import type { MissionBrief } from '../shared/missions'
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
export interface WorkSource {
  root: string
  runs: readonly RunInfo[]
  /** Its open Inbox items. */
  items: readonly InboxItem[]
  /** When a session came into its state (Unix seconds). */
  since(run: RunInfo): number
  missions?: readonly { mission: Mission; brief: MissionBrief }[]
}

/** The sessions of a workspace with those they started inside them, the one that changed last first. */
export function workList({ root, runs: all, items, since, missions = [] }: WorkSource, isThere: (folder: string) => boolean = existsSync): Work[] {
  const { sessions: runs, ofMission } = apart(all, missions)
  // What an agent of a mission started stands under that agent, while it is shown itself.
  const known = new Set([...runs, ...[...ofMission.values()].flat()].map((run) => run.id))
  const children = Map.groupBy(runs, (run) => (run.parent !== null && known.has(run.parent) ? run.parent : null))
  const asks = Map.groupBy(items, (item) => item.run_id)
  // A failure the user has not looked at yet.
  const failures = Map.groupBy(items.filter(({ kind }) => kind === 'error'), (item) => item.run_id)

  const build = (run: RunInfo): Work => {
    const helpers = (children.get(run.id) ?? []).map(build).sort(newest)
    const status = STATUS[Level.of(run)]
    const open = (asks.get(run.id) ?? []).map(askOf).filter((ask) => ask !== null).reverse()
    const failure = failures.get(run.id)?.at(-1)
    const own = failure && status === 'error' ? 'review' : groupOf(run, status, root, isThere)
    return {
      root, id: run.id, title: run.title, agent: run.agent, role: run.crew_id ? run.role : '', status,
      // A crew is where its most urgent member is: a leader that waits for a member who asks is the user's turn.
      group: WORK_GROUPS[Math.min(WORK_GROUPS.indexOf(own), ...helpers.map(({ group }) => WORK_GROUPS.indexOf(group)))]!,
      now: status === 'waiting' && open[0] ? sentence(open[0]) : failure && status === 'error' ? lastLine(failure.body) : run.last_line,
      asks: open, branch: run.branch, cwd: run.cwd, since: since(run), live: RunState.isLive(run.state), helpers
    }
  }
  const top = (children.get(null) ?? []).map(build)
  const groups = missions.map(({ mission, brief }): Work => {
    const helpers = (ofMission.get(mission.id) ?? []).map(build).sort(newest)
    const asking = brief.asks !== null || helpers.some(({ group }) => group === 'turn')
    return {
      root, id: mission.id, title: mission.title, agent: mission.seat.agent, role: '', status: asking ? 'waiting' : brief.planning || mission.state === 'running' ? 'working' : mission.state === 'done' && mission.delivered === null ? 'unseen' : 'idle',
      group: asking ? 'turn' : brief.planning || mission.state === 'running' ? 'working' : mission.state === 'done' && mission.delivered === null ? 'review' : 'earlier',
      now: '', asks: [], branch: mission.branch, cwd: '', since: mission.updated, live: mission.state === 'running', helpers, mission: brief
    }
  })
  return [...groups, ...top].sort(newest)
}

/** Those who work on a mission stand under it, while their part is open; what they did is on the mission's page. A session whose mission is gone is one like any other. */
function apart(all: readonly RunInfo[], missions: NonNullable<WorkSource['missions']>): { sessions: RunInfo[]; ofMission: Map<string, RunInfo[]> } {
  const open = new Map(missions.map(({ mission }) => {
    const working = mission.steps.flatMap(({ attempts }) => attempts.filter(({ closed }) => !closed).flatMap(({ run, review_run }) => [run, review_run]))
    return [mission.id, new Set([...working, mission.state === 'plan' ? mission.planner : null])]
  }))
  const missionOf = ({ mission }: RunInfo): string | null => (mission && open.has(mission.id) ? mission.id : null)
  const sessions = all.filter((run) => missionOf(run) === null)
  const mine = all.filter((run) => missionOf(run) !== null)
  const helpers = (runs: RunInfo[]): RunInfo[] => runs.filter((run) => open.get(run.mission!.id)!.has(run.id))
  return { sessions, ofMission: Map.groupBy(helpers(mine), (run) => run.mission!.id) }
}

const newest = (a: Work, b: Work): number => b.since - a.since || (a.id < b.id ? 1 : -1)

/** Why it failed: the last line that says something; none when that is only the command it was started with. */
const lastLine = (body: string): string => body.split('\n').slice(body.includes('\n') ? 1 : 0).findLast((line) => /[\p{L}\p{N}]/u.test(line) && !line.startsWith('$ '))?.trim().replace(/^✕ /, '') ?? ''
const sentence = ({ tool, text, command }: Ask): string => (tool ? `${tool}: ${(command ?? text).split('\n', 1)[0]}` : text.split('\n', 1)[0]!)

function groupOf(run: RunInfo, status: WorkStatus, root: string, isThere: (folder: string) => boolean): WorkGroup {
  if (status === 'waiting') return 'turn'
  if (status === 'working') return 'working'
  if (status === 'unseen') return 'review'
  // A worktree that is still there has work that was neither merged nor thrown away.
  const hasOwnFolder = run.cwd !== '' && !inside(run.cwd, root) && isThere(run.cwd)
  return hasOwnFolder || (status === 'error' && run.state !== 'failed') ? 'review' : 'earlier'
}
