import fs from 'node:fs/promises'
import path from 'node:path'
import * as home from './home'
import { now } from './model'
import { current } from './plugin_catalog'
import { type Destination, destinations, type Scope } from './skill_places/destinations'
import { Ledger, type Placed, recordsDir } from './skill_places/ledger'
import { backUp, clear, compare, copy, digestsOf, fingerprint, type Found, leadsTo, link, look, statesOf } from './skill_places/locations'
import { files, type SkillFile } from './skills/files'
import { type Skill, validName } from './skills/skill'
import { Home } from './user_plugins'
import { mapLimit } from './util/async'
import { reason } from './util/paths'

export { type Destination, destinations, type Scope } from './skill_places/destinations'

/**
 * Putting Cosmo's skills where agents read them: one real copy per skill in the shared `.agents/skills/<name>`, and a link to it (a
 * junction on Windows, a copy where neither can be made) in the folder of each agent that reads only its own.
 *
 * A plan comes first: what would happen at every place. Nothing is written until it is applied, and a place that changed in between is
 * skipped. Cosmo replaces and removes only what it placed itself and nobody changed, which a ledger tells; anything else is left alone,
 * and "Replace" keeps it in a backup folder first.
 */

/** `install` adds the skills; `update` renews them where they are, and never adds one for another agent. */
export type Mode = 'install' | 'update'

/** `changed`: someone changed this copy. `other`: something else has this name here. */
export type Reason = 'changed' | 'other'

export type Action =
  /** The shared copy is new. */
  | 'install'
  /** Cosmo's older copy gives way to the present one. */
  | 'update'
  /** The agent's folder gets a link to the shared copy. */
  | 'link'
  | 'no_change'
  /** Cosmo's copy or link of a skill it no longer offers goes. */
  | 'remove'
  /** Not Cosmo's: stays, unless the user picks Replace. */
  | { left_alone: Reason }

/** What happens at one place. */
export interface Op {
  skill: string
  /** The skill's folder here. */
  path: string
  /** In the shared folder (a real copy), not in an agent's own (a link). */
  shared: boolean
  action: Action
  /** The shared copy. */
  target: string
  /** What was here when it was planned. */
  fingerprint: string
}

export interface Plan {
  scope: Scope
  base: string
  destinations: Destination[]
  ops: Op[]
  skills: Skill[]
  /** Places in the ledger where nothing of Cosmo's is left. */
  gone: string[]
}

const isLeftAlone = (op: Op): boolean => typeof op.action === 'object'

export const Plan = {
  /** At how many places applying it changes something. */
  pending: (plan: Plan): number => plan.ops.filter((op) => op.action !== 'no_change' && !isLeftAlone(op)).length,
  leftAlone: (plan: Plan): Op[] => plan.ops.filter(isLeftAlone),
  at: (plan: Plan, destination: Destination): Op[] => plan.ops.filter((op) => path.dirname(op.path) === destination.root),
}

/** Skills worked on at once; each reads or writes a few small files at a few places. */
const AT_ONCE = 8

/** What installing (or updating) `skills` in the project or home folder `base` would do. Only reads. */
export async function plan(scope: Scope, base: string, skills: readonly Skill[], mode: Mode): Promise<Plan> {
  const ledger = Ledger.read(scope, base)
  const places = await destinations(scope, base)
  // The name becomes a folder in every place.
  const usable = skills.filter((skill) => validName(skill.name))
  const planned = await mapLimit(usable, AT_ONCE, (skill) => planSkill(skill, places, ledger, mode))
  const ops = planned.flat()
  const gone: string[] = []
  if (mode === 'install') await planLeaving(new Set(usable.map((skill) => skill.name)), places, ledger, ops, gone)
  return { scope, base, destinations: places, ops, skills: usable, gone }
}

async function planSkill(skill: Skill, [shared, ...own]: Destination[], ledger: Ledger, mode: Mode): Promise<Op[]> {
  const target = path.join(shared!.root, skill.name)
  const wanted = statesOf(await files(skill))
  const compared = (place: string, found: Extract<Found, { kind: 'folder' }>) => compare(found.files, wanted, ledger.filesIn(place))

  const agents: Op[] = []
  for (const { root } of own) {
    const place = path.join(root, skill.name)
    const found = await look(place)
    if (found.kind === 'nothing' && mode === 'update') continue
    agents.push({ skill: skill.name, path: place, shared: false, action: await linkAction(place, found), target, fingerprint: fingerprint(found) })
  }
  const found = await look(target)
  // An update adds nothing: the shared copy only comes back for a link to it.
  if (found.kind === 'nothing' && mode === 'update' && agents.every(isLeftAlone)) return agents
  return [{ skill: skill.name, path: target, shared: true, action: copyAction(found), target, fingerprint: fingerprint(found) }, ...agents]

  function copyAction(found: Found): Action {
    if (found.kind === 'nothing') return 'install'
    if (found.kind !== 'folder') return { left_alone: 'other' }
    return ({ same: 'no_change', ours: 'update', changed: { left_alone: 'changed' } } as const)[compared(target, found)]
  }

  async function linkAction(place: string, found: Found): Promise<Action> {
    if (found.kind === 'nothing') return 'link'
    if (found.kind === 'other') return { left_alone: 'other' }
    if (found.kind === 'link') {
      if (await leadsTo(found, place, target)) return 'no_change'
      const isBroken = found.real === null && ledger.hasLink(place)
      return isBroken ? 'link' : { left_alone: 'other' }
    }
    const state = compared(place, found)
    if (state === 'changed') return { left_alone: 'changed' }
    // A copy Cosmo made because no link could be made stays while it is up to date.
    return state === 'same' && ledger.filesIn(place).size ? 'no_change' : 'link'
  }
}

/** The skills Cosmo placed here before and no longer offers. The links go first: once the shared copy is gone they would look changed. */
async function planLeaving(offered: ReadonlySet<string>, places: Destination[], ledger: Ledger, ops: Op[], gone: string[]): Promise<void> {
  for (const { root, shared } of places.toReversed()) {
    for (const skill of ledger.namesIn(root)) {
      if (offered.has(skill)) continue
      const place = path.join(root, skill)
      const target = path.join(places[0]!.root, skill)
      const found = await look(place)
      const action = await leavingAction(place, target, found, ledger)
      if (action === null) gone.push(place)
      else ops.push({ skill, path: place, shared, action, target, fingerprint: fingerprint(found) })
    }
  }
}

/** null: what is here is not Cosmo's. */
async function leavingAction(place: string, target: string, found: Found, ledger: Ledger): Promise<Action | null> {
  if (found.kind === 'link') return ledger.hasLink(place) && (found.real === null || (await leadsTo(found, place, target))) ? 'remove' : null
  if (found.kind !== 'folder') return null
  return compare(found.files, new Map(), ledger.filesIn(place)) === 'changed' ? { left_alone: 'changed' } : 'remove'
}

// ---- applying ---------------------------------------------------------------------

/** What applying a plan did. */
export interface Report {
  destinations: Destination[]
  /** Shared copies written, new or updated. */
  written: number
  /** Agents' folders that got a link, or a copy where none could be made (`copied` counts those). */
  linked: number
  copied: number
  unchanged: number
  removed: number
  /** Left alone. */
  kept: string[]
  /** Where what the user had replaced is now. */
  backed_up: string[]
  /** Skipped: changed after it was planned. */
  changed_since_review: string[]
}

type Did = 'written' | 'linked' | 'copied' | 'unchanged' | 'removed' | 'kept' | 'changed'

interface Outcome {
  place: string
  did: Did | { failed: string }
  backup: string | null
  /** For the ledger; undefined: what it says stays. */
  placed?: Placed | null
}

/**
 * Carry out a plan. `replace` holds the paths left alone that the user chose to replace. What fails at one place does not stop the others;
 * the failures are thrown together at the end, after what was done is written down.
 */
export async function apply(plan: Plan, replace: ReadonlySet<string>): Promise<Report> {
  const skills = new Map(plan.skills.map((skill) => [skill.name, skill]))
  let backups: Promise<string> | null = null
  const backupDir = () => (backups ??= newBackupDir(plan))
  const applied = await mapLimit([...Map.groupBy(plan.ops, (op) => op.skill)], AT_ONCE, async ([name, ops]) => {
    const skill = skills.get(name)
    let content: Promise<SkillFile[]> | null = null
    const read = skill ? () => (content ??= files(skill)) : null
    const outcomes: Outcome[] = []
    // In order: links need the copy they lead to.
    for (const op of ops) outcomes.push(await carryOut(op, plan, read, replace.has(op.path) ? backupDir : null))
    return outcomes
  })
  const outcomes = applied.flat()
  const changes = outcomes.flatMap(({ place, placed }): [string, Placed | null][] => (placed === undefined ? [] : [[place, placed]]))
  Ledger.record(plan.scope, plan.base, new Map([...plan.gone.map((place): [string, null] => [place, null]), ...changes]))
  const failures = outcomes.flatMap(({ place, did, backup }) =>
    typeof did === 'object' ? [`${place}: ${did.failed}${backup ? ` (what was there is in ${backup})` : ''}`] : [],
  )
  if (failures.length) throw new Error(failures.join('\n'))
  return reportOf(plan, outcomes)
}

async function newBackupDir({ scope, base }: Plan): Promise<string> {
  const dir = path.join(recordsDir(scope, base), 'skill-backups')
  await fs.mkdir(dir, { recursive: true })
  return fs.mkdtemp(path.join(dir, `${now()}-`))
}

/** One place. `read` gives the skill's files, null for one no longer offered; `backupDir` is given when what is left alone is to be replaced. */
async function carryOut(op: Op, { scope, base }: Plan, read: (() => Promise<SkillFile[]>) | null, backupDir: (() => Promise<string>) | null): Promise<Outcome> {
  const outcome: Outcome = { place: op.path, did: 'unchanged', backup: null }
  try {
    const found = await look(op.path)
    if (fingerprint(found) !== op.fingerprint) return { ...outcome, did: 'changed' }
    let { action } = op
    if (typeof action === 'object') {
      if (!backupDir) return { ...outcome, did: 'kept', placed: null }
      outcome.backup = await backUp(op.path, found, base, await backupDir())
      await clear(op.path)
      outcome.placed = null
      action = read === null ? 'remove' : op.shared ? 'install' : 'link'
    }
    return { ...outcome, ...(await perform(action, op, found, read ? await read() : [], scope === 'project')) }
  } catch (e) {
    return { ...outcome, did: { failed: reason(e) } }
  }
}

async function perform(action: Exclude<Action, object>, op: Op, found: Found, content: SkillFile[], isProject: boolean): Promise<Pick<Outcome, 'did' | 'placed'>> {
  const copied = (): Placed => ({ kind: 'copy', files: digestsOf(statesOf(content)) })
  switch (action) {
    case 'no_change':
      return { did: 'unchanged', placed: found.kind === 'link' ? { kind: 'link' } : copied() }
    case 'install':
    case 'update':
      await copy(op.path, content, found)
      return { did: 'written', placed: copied() }
    case 'remove':
      await clear(op.path)
      return { did: 'removed', placed: null }
    case 'link':
      await clear(op.path)
      try {
        await link(op.path, op.target, isProject)
        return { did: 'linked', placed: { kind: 'link' } }
      } catch {
        await copy(op.path, content, { kind: 'nothing' })
        return { did: 'copied', placed: copied() }
      }
  }
}

function reportOf(plan: Plan, outcomes: Outcome[]): Report {
  const places = (did: Did) => outcomes.filter((outcome) => outcome.did === did).map(({ place }) => place)
  const count = (did: Did) => places(did).length
  return {
    destinations: plan.destinations,
    written: count('written'),
    linked: count('linked') + count('copied'),
    copied: count('copied'),
    unchanged: count('unchanged'),
    removed: count('removed'),
    kept: places('kept'),
    backed_up: outcomes.map(({ backup }) => backup).filter((backup) => backup !== null),
    changed_since_review: places('changed'),
  }
}

// ---- this computer ----------------------------------------------------------------

/** The skills for every project: Cosmo's own, and those of the plugins the user installed and has on. */
function globalSkills(): Skill[] {
  const own = current().skills
  return [...own, ...Home.user().skills().filter((skill) => !own.some(({ name }) => name === skill.name))]
}

export const planGlobal = (mode: Mode): Promise<Plan> => plan('global', home.dir(), globalSkills(), mode)

/** Take away the skills Cosmo placed on this computer (its own, unchanged ones). */
export const uninstallGlobal = async (): Promise<Report> => apply(await plan('global', home.dir(), [], 'install'), new Set())

/** Whether Cosmo placed skills on this computer. */
export const globalInstalled = (): boolean => !Ledger.read('global', home.dir()).isEmpty()

/** At how many places on this computer a newer version of a skill waits. */
export const globalUpdates = async (): Promise<number> => (globalInstalled() ? Plan.pending(await planGlobal('update')) : 0)
