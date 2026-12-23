import { workspace_trust } from '../core/config'
import type { Seat } from '../core/crew'
import * as missions from '../core/missions'
import { type Attempt, type Mission, progress, type Step } from '../core/missions'
import { MissionDriver } from '../core/missions/driver'
import { before } from '../core/missions/plan'
import type { Orchestrator } from '../core/orchestrator'
import { RunState } from '../core/orchestrator'
import { Emitter } from '../core/util/emitter'
import type { Workspace } from '../core/workspace'
import type { AttemptView, MissionBrief, MissionKey, MissionView, QuestionKind, StepView } from '../shared/missions'
import type { Sessions } from './sessions'
import type { Settings } from './settings'
import type { Resident } from './workspaces'

interface Events {
  change: MissionKey
  /** Something waits for the user that did not before. */
  asks: MissionKey & { kind: QuestionKind; step: string | null }
  /** All its steps are merged. */
  over: MissionKey
}

/** The missions of all open workspaces, and who carries them out. */
export class Missions extends Emitter<Events> implements Resident {
  private readonly entries = new Map<string, { ws: Workspace; driver: MissionDriver }>()
  private clock: NodeJS.Timeout | null = null

  constructor(private readonly settings: Settings, private readonly sessions: Sessions) {
    super()
    sessions.missionsOf = (root) => {
      const agents = sessions.of(root)
      return this.all(root).map((mission) => ({ mission, brief: missionBrief(mission, agents) }))
    }
    this.on('change', ({ root }) => sessions.emit('change', { root }))
    settings.on('change', () => {
      for (const { driver } of this.entries.values()) driver.setConfig(settings.get())
    })
    workspace_trust.onChange(() => {
      for (const { driver } of this.entries.values()) driver.goOn()
    })
  }

  open(ws: Workspace): Promise<void> {
    const { root } = ws
    const driver = new MissionDriver(this.sessions.of(root), this.settings.get())
    this.entries.set(root, { ws, driver })
    driver.on('change', ({ id }) => this.emit('change', { root, id }))
    driver.on('asks', ({ id, question }) => this.emit('asks', { root, id, kind: question.kind, step: question.step?.title ?? null }))
    driver.on('over', ({ id }) => this.emit('over', { root, id }))
    ws.events.on('change', ({ domain, ids }) => {
      if (domain === 'missions') this.emit('change', { root, id: ids.length === 1 ? (/(m-[a-z0-9]+)\.json$/.exec(ids[0]!)?.[1] ?? '') : '' })
    })
    this.clock ??= setInterval(() => {
      for (const { driver } of this.entries.values()) driver.tick()
    }, 1000)
    return Promise.resolve()
  }

  /** Before the sessions close: what they end with now says nothing about the work. */
  close(root: string): Promise<void> {
    this.entries.get(root)?.driver.close()
    this.entries.delete(root)
    if (this.entries.size === 0 && this.clock) {
      clearInterval(this.clock)
      this.clock = null
    }
    return Promise.resolve()
  }

  driver(root: string): MissionDriver {
    const entry = this.entries.get(root)
    if (!entry) throw new Error(`${root} is not open`)
    return entry.driver
  }

  store(root: string): Workspace['store'] {
    const entry = this.entries.get(root)
    if (!entry) throw new Error(`${root} is not open`)
    return entry.ws.store
  }

  all(root: string): Mission[] {
    const entry = this.entries.get(root)
    return entry ? missions.load(entry.ws.store) : []
  }

  view({ root, id }: MissionKey): MissionView | null {
    const mission = missions.get(this.store(root), id)
    return mission && missionView(root, mission, this.sessions.of(root))
  }
}

/** Whether its planner is at it. */
const isPlanning = (mission: Mission, agents: Orchestrator): boolean => {
  const run = mission.state === 'plan' && mission.planner ? agents.run(mission.planner) : null
  return run !== null && (RunState.isBusy(run.state) || run.state === 'queued')
}

export function missionBrief(mission: Mission, agents: Orchestrator): MissionBrief {
  const [question] = progress.questions(mission)
  return {
    state: mission.state,
    done: mission.steps.filter((step) => progress.stateOf(mission, step) === 'done').length,
    total: mission.steps.filter((step) => !step.dropped).length,
    planning: isPlanning(mission, agents),
    asks: question ? { kind: question.kind, step: question.step?.title ?? null } : null
  }
}

function missionView(root: string, mission: Mission, agents: Orchestrator): MissionView {
  const { id, title, goal, state, base, branch, trouble, seat, review, reviewer, limits, planner, delivered, place } = mission
  const there = (run: string | null): string | null => (run && agents.run(run) ? run : null)
  return {
    root, id, title, goal, state, base, branch, place, trouble, seat, review, reviewer, limits,
    spent: progress.spent(mission),
    questions: progress.questions(mission).map(({ kind, step }) => ({ kind, step: step?.id ?? null })),
    problems: missions.problems(mission),
    steps: mission.steps.map((step) => stepView(mission, step, there)),
    planner: there(planner),
    planning: isPlanning(mission, agents),
    delivered: delivered !== null
  }
}

function stepView(mission: Mission, step: Step, there: (run: string | null) => string | null): StepView {
  const { id, title, brief, needs, owns, checks, seats } = step
  return { id, title, brief, needs, owns, checks, seats, state: progress.stateOf(mission, step), attempts: step.attempts.map((attempt) => attemptView(attempt, there)), wave: waveOf(mission.steps, step) }
}

/** How many steps come before it, one after the other. In a plan that goes round in circles it is where it stands. */
function waveOf(steps: Step[], step: Step, seen: ReadonlySet<string> = new Set()): number {
  if (before(steps, step).has(step.id) || seen.has(step.id)) return 0
  const needed = steps.filter((other) => step.needs.includes(other.id))
  return needed.length === 0 ? 0 : 1 + Math.max(...needed.map((other) => waveOf(steps, other, new Set([...seen, step.id]))))
}

function attemptView({ id, round, seat, phase, run, review_run, cwd, branch, fixes, report, results, tokens, why, started, ended }: Attempt, there: (run: string | null) => string | null): AttemptView {
  const { input, output, cache_read, cache_write } = tokens
  return { id, round, seat: seat satisfies Seat, phase, run: there(run), review_run: there(review_run), cwd, branch, fixes, report, results, tokens: input + output + cache_read + cache_write, why, started, ended }
}
