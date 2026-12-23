import * as places from '../core/skill_places'
import * as plugins from '../core/plugins'
import * as skills from '../core/skills'
import { pad, type Context, type Words } from './context'
import { Usage } from './command'

/** The workspace's skills (enabled plugins' and its own), outside a workspace the built-in ones. */
const available = (c: Context): skills.Skill[] => (c.inWorkspace() ? plugins.activeSkills(c.store) : skills.builtIn())

export function list(c: Context): void {
  for (const skill of available(c)) c.say(`${skill.name}\t${skill.description}`)
}

export function get(c: Context, a: Words & { reference: string | null; references: boolean; full: boolean }): void {
  const name = a.words[0]!
  const skill = [...available(c), ...skills.builtIn()].find((s) => s.name === name)
  if (!skill) throw new Error(`no skill \`${name}\`. Run \`cosmo skills list\`.`)
  if (a.references) {
    for (const reference of skill.references) c.say(reference)
    return
  }
  if (a.reference !== null) {
    const wanted = a.reference.replace(/^references\//, '').replace(/\.md$/, '')
    const text = skill.references.includes(wanted) ? skills.reference(wanted) : null
    if (text === null) throw new Error(`\`${name}\` has no reference \`${wanted}\``)
    c.io.out(text)
    return
  }
  c.io.out(skills.Skill.toMarkdown(skill))
  if (!a.full) return
  for (const reference of skill.references) {
    const text = skills.reference(reference)
    if (text !== null) c.say(`\n---\n\n<!-- references/${reference}.md -->\n\n${text}`)
  }
}

/** Installs the skills in the agents' folders, or refreshes the copies that are there. */
export async function place(c: Context, mode: places.Mode, a: { global: boolean; project: boolean; dryRun: boolean; force: boolean }): Promise<void> {
  const global = a.global || (!a.project && !c.inWorkspace())
  const plan = global ? await places.planGlobal(mode) : await planProject(c, mode, a.dryRun)
  printPlan(c, plan)
  if (a.dryRun) return
  const replace = a.force ? places.Plan.leftAlone(plan).map((op) => op.path) : []
  printReport(c, await places.apply(plan, new Set(replace)))
}

async function planProject(c: Context, mode: places.Mode, dryRun: boolean): Promise<places.Plan> {
  const found = available(c)
  if (!dryRun) await skills.writeProjectFiles(c.store, c.root, found)
  return places.plan('project', c.root, found, mode)
}

export async function uninstall(c: Context, a: { global: boolean }): Promise<void> {
  if (!a.global) throw new Usage()
  printReport(c, await places.uninstallGlobal())
}

const ACTIONS: Record<string, string> = {
  install: 'will install',
  update: 'will update',
  link: 'will link',
  no_change: 'no change',
  remove: 'will remove',
  changed: "left alone: you've changed this copy",
  other: 'left alone: a different skill already uses this name'
}

function printPlan(c: Context, plan: places.Plan): void {
  for (const destination of plan.destinations) {
    c.say(`${destination.root}${destination.agents.length ? `  (${destination.agents.join(', ')})` : ''}`)
    for (const op of places.Plan.at(plan, destination)) c.say(`  ${pad(op.skill, 22)} ${ACTIONS[typeof op.action === 'string' ? op.action : op.action.left_alone]}`)
  }
}

function printReport(c: Context, r: places.Report): void {
  const copies = r.copied > 0 ? ` (${r.copied} as copies: links unavailable)` : ''
  c.say(`${r.written} written, ${r.linked} linked${copies}, ${r.unchanged} up to date, ${r.removed} removed`)
  for (const path of r.kept) c.say(`left alone: ${path}`)
  for (const path of r.backed_up) c.say(`replaced; the old one is in ${path}`)
  for (const path of r.changed_since_review) c.say(`changed since it was planned, skipped: ${path}`)
}
