import type { Seat } from '../../core/crew'
import * as missions from '../../core/missions'
import { Mission, type Step } from '../../core/missions'
import type { AgentChoice } from '../../shared/agents'
import type { MissionKey, MissionPatch, MissionView, StepPatch } from '../../shared/missions'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'

const seatOf = ({ agent, model, effort, permission }: AgentChoice, role = 'lead'): Seat => ({ role, agent, model, effort, permission, instructions: '' })

/** One line of the goal, as its name until somebody finds a better one. */
function titleOf(goal: string): string {
  const line = goal.trim().split('\n', 1)[0]!.replace(/^[#>*\s-]+|\.$/g, '')
  return line.length <= 60 ? line : `${line.slice(0, 60).replace(/\s+\S*$/, '')}…`
}

/** Goals that several agents reach step by step: planning, starting, deciding, bringing home. */
export const missionsFeature = (app: App) => {
  const { missions: all } = app
  /** Only while it waits for the yes: afterwards the agents have been told. */
  const plan = ({ root, id }: MissionKey, change: (mission: Mission) => void): void => {
    missions.edit(all.store(root), id, (mission) => {
      if (mission.state !== 'plan') throw new Error(text('mission.begun'))
      change(mission)
    })
    all.emit('change', { root, id })
  }
  const stepOf = (mission: Mission, step: string): Step => {
    const found = mission.steps.find((one) => one.id === step)
    if (!found) throw new Error(text('missions.gone'))
    return found
  }
  return {
    call: {
      /** Makes one and has an agent write its plan. `base`: the branch it starts from; null for the one the project is on when it starts. Returns its id. */
      create(root: string, goal: string, who: AgentChoice, base: string | null = null): string {
        if (!goal.trim()) throw new Error(text('missions.no_goal'))
        const mission = missions.add(all.store(root), { ...Mission.new_(titleOf(goal), goal.trim(), base ?? ''), seat: seatOf(who) })
        try {
          all.driver(root).plan(mission.id)
        } catch (e) {
          missions.remove(all.store(root), mission.id)
          throw e
        }
        return mission.id
      },
      /** The planner begins anew; what it had written is gone. */
      replan: ({ root, id }: MissionKey): void => void all.driver(root).plan(id),
      change: (key: MissionKey, { who, reviewer, parallel, tokens, review, ...words }: MissionPatch): void => plan(key, (mission) => {
        Object.assign(mission, words, who && { seat: seatOf(who) }, review && { review })
        if (reviewer !== undefined) mission.reviewer = reviewer && seatOf(reviewer, 'reviewer')
        if (mission.review === 'agent' || mission.review === 'large') mission.reviewer ??= { ...mission.seat, role: 'reviewer' }
        if (parallel !== undefined) mission.limits.parallel = Math.max(1, Math.min(12, Math.floor(parallel)))
        if (tokens !== undefined) mission.limits.tokens = tokens
      }),
      changeStep: (key: MissionKey, step: string, { who, ...patch }: StepPatch): void => plan(key, (mission) => {
        Object.assign(stepOf(mission, step), patch, who && { seats: who.map((one) => seatOf(one)) })
      }),
      addStep(key: MissionKey): string {
        let id = ''
        plan(key, (mission) => {
          for (let n = mission.steps.length + 1; !id; n++) if (!mission.steps.some((step) => step.id === `step-${n}`)) id = `step-${n}`
          mission.steps.push({ id, title: text('missions.new_step'), brief: '', needs: [], owns: [], seats: [], checks: [], attempts: [], granted: 0, notes: [], dropped: false })
        })
        return id
      },
      /** Those that needed it now need nothing in its place. */
      removeStep: (key: MissionKey, step: string): void => plan(key, (mission) => {
        mission.steps = mission.steps.filter((one) => one.id !== step)
        for (const one of mission.steps) one.needs = one.needs.filter((need) => need !== step)
      }),
      start: ({ root, id }: MissionKey): Promise<void> => all.driver(root).approve(id),
      pause: ({ root, id }: MissionKey): void => all.driver(root).pause(id),
      /** `tokens`: a new limit for it, when it stopped at the last one. */
      resume({ root, id }: MissionKey, tokens?: number | null): void {
        if (tokens !== undefined) missions.edit(all.store(root), id, (mission) => void (mission.limits.tokens = tokens))
        all.driver(root).resume(id)
      },
      stop: ({ root, id }: MissionKey): void => all.driver(root).stop(id),
      accept: ({ root, id }: MissionKey, attempt: string): void => all.driver(root).choose(id, attempt),
      revise: ({ root, id }: MissionKey, attempt: string, note: string): void => all.driver(root).askForChanges(id, attempt, note),
      retry: ({ root, id }: MissionKey, step: string, note: string, who?: AgentChoice): void => all.driver(root).retry(id, step, note, who && [seatOf(who)]),
      drop: ({ root, id }: MissionKey, step: string): void => all.driver(root).drop(id, step),
      /** Brings what it made into the branch it came from. */
      deliver: ({ root, id }: MissionKey): Promise<void> => all.driver(root).deliver(id),
      remove: ({ root, id }: MissionKey): Promise<void> => all.driver(root).remove(id)
    },
    live: {
      /** One mission with its plan and where each step is; null when it is gone. */
      one: snapshot<MissionKey, MissionView | null>((key) => all.view(key), (key, changed) => {
        const mine = ({ root, id }: MissionKey): void => {
          if (root === key.root && (id === key.id || !id)) changed()
        }
        const stops = [all.on('change', mine), app.sessions.on('run', ({ root, id }) => {
          if (root === key.root && app.sessions.run(root, id)?.mission?.id === key.id) changed()
        })]
        return () => stops.forEach((stop) => stop())
      })
    }
  }
}
