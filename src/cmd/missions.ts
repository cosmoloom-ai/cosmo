import fs from 'node:fs'
import { AppConfig } from '../core/config'
import { Seat } from '../core/crew'
import * as git from '../core/git'
import * as missions from '../core/missions'
import { type Attempt, Mission, progress, REVIEWS, type Step } from '../core/missions'
import { aloneBy, inWords, readPlan, setPlan } from '../core/missions/plan_file'
import { agentByName } from '../core/orchestrator/agent_name'
import { Effort, Permission } from '../core/providers'
import { choice, Usage } from './command'
import { count, type Context, pad, type Words } from './context'
import { pathOf } from './paths'

export const find = (c: Context, id: string): Mission => {
  const mission = missions.get(c.store, id)
  if (!mission) throw new Error(`no mission \`${id}\`; see \`cosmo mission list\``)
  return mission
}

/** What an agent may not do: it plans and works, and the user decides. */
export function usersOnly(c: Context, what: string): void {
  if (c.run !== null) throw new Error(`only the user can ${what}: tell them what you think, with \`cosmo ask --wait "…"\``)
}

export function list(c: Context): void {
  const all = missions.load(c.store)
  c.answer(all, () => {
    if (all.length === 0) c.say('No missions. Make one with `cosmo mission new "<goal>"`.')
    for (const mission of all) c.say(`${mission.id}  ${pad(mission.state, 8)} ${pad(doneOf(mission), 6)} ${mission.title}`)
  })
}

const doneOf = ({ steps }: Mission): string => `${steps.filter((step) => step.attempts.some(({ phase }) => phase === 'merged')).length}/${steps.length}`

export function show(c: Context, { words: [id] }: Words): void {
  const mission = find(c, id!)
  c.answer(mission, () => {
    c.say(`${mission.title}  (${mission.state})`)
    if (mission.trouble) c.say(`! ${mission.trouble}`)
    c.say(mission.goal.trim())
    c.say(`Branch ${mission.branch}${mission.base ? ` from ${mission.base}` : ''}; ${count(progress.spent(mission), 'token')} so far.`)
    for (const step of mission.steps) {
      c.say()
      c.say(`${step.id}  ${progress.stateOf(mission, step)}  ${step.title}`)
      if (step.needs.length > 0) c.say(`  after   ${step.needs.join(', ')}`)
      if (step.owns.length > 0) c.say(`  owns    ${step.owns.join(', ')}`)
      for (const check of step.checks) c.say(`  check   ${check}`)
      for (const attempt of step.attempts) c.say(`  ${attempt.id}  ${attempt.phase}  ${attempt.seat.agent}  ${attempt.branch ?? ''}${attempt.why ? `\n    ${attempt.why.trim().split('\n', 1)[0]}` : ''}`)
    }
  })
}

interface New extends Words {
  title: string | null
  file: string | null
  agent: string | null
  model: string | null
  effort: string | null
  permission: string | null
  review: string | null
  reviewer: string | null
  parallel: number | null
  tokens: number | null
}

export async function create(c: Context, a: New): Promise<void> {
  const goal = a.words.join(' ').trim()
  if (!goal) throw new Usage()
  const config = AppConfig.load()
  const seatOf = (name: string | null, model: string | null = null): Seat => {
    const agent = name === null ? config.default_agent : agentByName(name)
    if (!agent) throw new Error(`no agent is called \`${name}\``)
    const { default_model, default_effort, default_permission } = AppConfig.provider(config, agent)
    return { ...Seat.default(), agent, model: model ?? default_model, effort: default_effort, permission: default_permission }
  }
  const base = await git.userAsked(() => git.currentBranch(c.root)).catch(() => null)
  const mission = Mission.new_(a.title?.trim() || firstWords(goal), goal, base ?? '')
  mission.seat = seatOf(a.agent, a.model)
  if (a.effort !== null) {
    const effort = Effort.fromLevel(a.effort)
    if (!effort) throw new Usage(`\`${a.effort}\` is no effort: use one of the model's, such as low, medium or high`)
    mission.seat.effort = effort
  }
  if (a.permission !== null) {
    usersOnly(c, 'choose what agents may do')
    mission.seat.permission = choice('permission', a.permission, Permission.LEADER)
  }
  if (a.review !== null) mission.review = choice('review', a.review, REVIEWS)
  else if (a.reviewer !== null) mission.review = 'agent'
  if (a.reviewer !== null) mission.reviewer = seatOf(a.reviewer)
  else if (mission.review === 'agent' || mission.review === 'large') mission.reviewer = { ...mission.seat }
  if (a.parallel) mission.limits.parallel = a.parallel
  if (a.tokens) mission.limits.tokens = a.tokens
  if (a.file !== null) setPlan(mission, readPlan(await textOf(c, a.file), mission))
  missions.add(c.store, mission)
  c.answer(mission, () => {
    c.say(`${mission.id}  ${mission.title}`)
    if (a.file !== null) sayProblems(c, mission)
  })
}

const firstWords = (goal: string): string => {
  const line = goal.split('\n', 1)[0]!
  return line.length <= 60 ? line : `${line.slice(0, 60).replace(/\s+\S*$/, '')}…`
}

const textOf = async (c: Context, file: string): Promise<string> => (file === '-' ? c.io.stdin() : fs.readFileSync(pathOf(file), 'utf8'))

/** Hands in the plan of a mission that has not begun. */
export async function plan(c: Context, { words: [id], file, alone, check }: Words & { file: string | null; alone: boolean; check: string[] }): Promise<void> {
  const before = find(c, id!)
  if (alone ? file !== null : check.length > 0) throw new Usage('either `--alone` with its `--check`s, or `--file`, where each step has its own')
  const steps = alone ? aloneBy(before, check) : readPlan(await textOf(c, file ?? '-'), before)
  missions.edit(c.store, id!, (mission) => setPlan(mission, steps))
  const mission = find(c, id!)
  c.answer(mission, () => {
    c.say(`${count(mission.steps.length, 'step')} in the plan of ${mission.title}.`)
    sayProblems(c, mission)
  })
}

function sayProblems(c: Context, mission: Mission): void {
  const found = missions.problems(mission)
  for (const problem of found) c.say(`${problem.blocks ? 'must be fixed' : 'note'}: ${inWords(problem)}`)
  c.say(found.some(({ blocks }) => blocks) ? 'It cannot start like this.' : 'It can start. The user reads it and starts it.')
}

export async function start(c: Context, { words: [id] }: Words): Promise<void> {
  usersOnly(c, 'start a mission')
  const mission = find(c, id!)
  if (mission.state === 'paused') missions.edit(c.store, mission.id, progress.resume)
  else await (await import('../core/missions/begin')).begin(c, mission.id)
  c.answer(find(c, mission.id), () => c.say(`Started ${mission.title}. Cosmo works on it while the app is open.`))
}

export const pause = (c: Context, a: Words): void => change(c, a, 'pause a mission', (mission) => {
  if (mission.state !== 'running') throw new Error('it is not running')
  progress.pause(mission, null)
})
export const stop = (c: Context, a: Words): void => change(c, a, 'stop a mission', progress.stop)
export const drop = (c: Context, a: Words): void => change(c, a, 'leave a step out', (mission) => progress.drop(stepOf(mission, a.words[1]!)))
export const retry = (c: Context, a: Words): void =>
  change(c, a, 'have a step tried again', (mission) => progress.retry(mission, stepOf(mission, a.words[1]!), a.words.slice(2).join(' ')))
export const accept = (c: Context, a: Words): void => change(c, a, 'accept work', (mission) => {
  const step = stepOf(mission, a.words[1]!)
  progress.choose(step, waiting(step, a.words[2]))
})
export const revise = (c: Context, a: Words): void =>
  change(c, a, 'send work back', (mission) => progress.askForChanges(waiting(stepOf(mission, a.words[1]!), undefined), a.words.slice(2).join(' ')))

function change(c: Context, { words: [id] }: Words, what: string, how: (mission: Mission) => void): void {
  usersOnly(c, what)
  find(c, id!)
  missions.edit(c.store, id!, how)
  const mission = find(c, id!)
  c.answer(mission, () => c.say(`${mission.title}: ${mission.state}`))
}

function stepOf(mission: Mission, id: string): Step {
  const step = mission.steps.find((one) => one.id === id)
  if (!step) throw new Error(`no step \`${id}\`; there are ${mission.steps.map((one) => one.id).join(', ') || 'none'}`)
  return step
}

/** The attempt that waits for the user's word; with several, which one has to be said. */
function waiting(step: Step, id: string | undefined): Attempt {
  const open = step.attempts.filter(({ phase }) => phase === 'passed')
  const found = id === undefined ? (open.length === 1 ? open[0] : undefined) : open.find((attempt) => attempt.id === id)
  if (!found) throw new Error(open.length === 0 ? `\`${step.id}\` has no work that waits for you` : `say which one: ${open.map((attempt) => attempt.id).join(', ')}`)
  return found
}
