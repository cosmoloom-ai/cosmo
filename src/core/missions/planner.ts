import { AppConfig } from '../config'
import type { Orchestrator, RunInfo } from '../orchestrator'
import { RunSpec, RunState } from '../orchestrator'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import { planBrief } from './brief'
import type { Attempt, Mission } from './mission'
import * as repo from './repo'

/**
 * The session that writes the plan. It has a worktree of its own from the start: when the user says yes, it goes on there with the first
 * step, and what it has read of the project is not read again by another agent.
 */
export class Planner {
  constructor(private readonly agents: Orchestrator) {}

  private of = ({ planner }: Mission): RunInfo | null => (planner === null ? null : this.agents.run(planner))

  start(mission: Mission): string {
    this.letGo(mission)
    return this.agents.start({
      ...RunSpec.default(), title: `${mission.title}: plan`, prompt: planBrief(mission), seat: mission.seat, placement: 'worktree', base: mission.base || null, is_leader: true,
      mission: { id: mission.id, attempt: null, reviews: false }
    })
  }

  /** In a turn: it may still be saying that the plan is there. */
  isBusy(mission: Mission): boolean {
    const run = this.of(mission)
    return run !== null && RunState.isBusy(run.state)
  }

  /** The session, when it can go on with `attempt`: it is the agent the user chose for it, and its worktree is where the mission's branch is. */
  async goesOn(config: AppConfig, mission: Mission, { seat }: Attempt): Promise<RunInfo | null> {
    const run = this.of(mission)
    if (!run || run.cwd === this.agents.workspace.root || run.limited || !(RunState.isLive(run.state) || run.resumable)) return null
    const { agent, model, effort, permission } = AppConfig.resolve(config, seat)
    if (run.agent !== agent || run.model !== model || run.effort !== effort || run.permission !== permission) return null
    return repo.follow(run.cwd, mission.branch).then(() => run, () => null)
  }

  /** It is not needed any more, nor is its worktree. */
  letGo(mission: Mission): void {
    const run = this.of(mission)
    if (!run) return
    this.agents.stop(run.id)
    if (run.cwd) void repo.clear(this.agents.workspace, run.cwd, true, true).catch((e: unknown) => logWarn(`mission ${mission.id}: ${reason(e)}`))
  }
}
