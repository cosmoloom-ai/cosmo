import { Seat } from '../crew'
import { t } from '../i18n'
import { agentByName } from '../orchestrator/agent_name'
import { fields, list, optStr, str, strs } from '../util/fields'
import type { Mission } from './mission'
import { Step } from './mission'
import { type Problem, problems } from './plan'

/** A plan as an agent or the user writes it: `{"steps": [{id, title, brief, owns, needs, checks, agents}]}`. Several agents race. */
export interface PlanFile {
  title: string | null
  steps: Step[]
}

/** Reads a plan for `mission`. Only what a plan can say is taken: nothing in it makes a step look done, or gives an agent more than the mission's may. */
export function readPlan(text: string, mission: Pick<Mission, 'seat'>): PlanFile {
  let raw: unknown
  try {
    // Agents like to put a fence around it.
    raw = JSON.parse(text.trim().replace(/^```\w*\n([^]*)\n```$/, '$1'))
  } catch (e) {
    throw new Error(`the plan is not valid JSON: ${(e as Error).message}`, { cause: e })
  }
  const plan = fields(Array.isArray(raw) ? { steps: raw } : raw)
  return { title: optStr(plan.title)?.trim() || null, steps: list(plan.steps, (step) => readStep(step, mission.seat)) }
}

function readStep(raw: unknown, seat: Seat): Step {
  const f = fields(raw)
  const { id, title, brief, needs, owns, checks } = Step.from({ ...f, id: f.id ?? slugId(str(f.title, '')) })
  const seats = strs(f.agents).map((name): Seat => {
    const agent = agentByName(name)
    if (!agent) throw new Error(`step \`${id}\`: no agent is called \`${name}\``)
    // Another agent has other models.
    return agent === seat.agent ? { ...seat } : { ...Seat.default(), agent, permission: seat.permission }
  })
  return { ...Step.from({}), id, title: title || id, brief, needs, owns: owns.map(plainPath), checks, seats }
}

const slugId = (title: string): string => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24)

/** `./src/cart/` is `src/cart`. A path out of the repository is nobody's to own. */
function plainPath(path: string): string {
  const plain = path.trim().replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  if (plain.startsWith('/') || /^[a-z]:/i.test(plain) || plain.split('/').includes('..')) throw new Error(`\`${path}\` is outside the repository`)
  return plain
}

/** The plan for work that one agent does: the goal says all there is to say. */
export const aloneBy = ({ title }: Pick<Mission, 'title'>, checks: string[]): PlanFile => ({ title: null, steps: [{ ...Step.from({}), id: 'work', title, checks: checks.map((line) => line.trim()).filter(Boolean) }] })

/** Puts a plan into a mission that has not begun. Returns what is still wrong with it. */
export function setPlan(mission: Mission, { title, steps }: PlanFile): Problem[] {
  if (mission.state !== 'plan') throw new Error(t('mission.begun'))
  if (title) mission.title = title
  Object.assign(mission, { steps, trouble: null })
  return problems(mission)
}

/** A problem in words for an agent or a terminal. */
export function inWords({ kind, steps, detail }: Problem): string {
  const names = steps.map((id) => `\`${id}\``).join(', ')
  switch (kind) {
    case 'no_steps': return 'the plan has no steps'
    case 'no_id': return 'a step has neither an id nor a title'
    case 'same_id': return `more than one step has the id ${names}`
    case 'no_brief': return `${names} has no brief: its agent would not know what to do`
    case 'unknown_need': return `${names} needs \`${detail}\`, which is not a step`
    case 'circle': return `${names} wait for each other`
    case 'shared_files': return `${names} both change \`${detail}\`, so they cannot work side by side: give it to one of them, or let one need the other`
    case 'no_checks': return `${names} has no check: Cosmo cannot tell whether its work is right`
  }
}
