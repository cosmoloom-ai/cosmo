import fs from 'node:fs'
import path from 'node:path'
import * as pipeline from '../../core/pipeline'
import { type Output, PipelineState, Requirement, type Step } from '../../core/pipeline'
import type { AgentKind } from '../../core/providers'
import * as screens from '../../core/screens'
import { Screen } from '../../core/screens'
import { replaceFile, type Store } from '../../core/store'
import * as tasks from '../../core/tasks'
import { fields, list, num, optStr, str, strs } from '../../core/util/fields'
import type { PlanPart, PlanReview } from '../../shared/plan'

/** With the worktree data, which git leaves out: what waits for the user's look is between them and the agent. */
const FILE = 'worktrees/plan-reviews.json'

/** A file an agent wrote, as it was before and as the agent left it. */
interface Change {
  /** From the workspace's root on. */
  path: string
  before: string | null
  after: string | null
}

interface Made {
  title: string
  output: Output | null
  is_new: boolean
}

/** What is kept of a piece of an agent's work until the user approves it or takes it back. */
export interface Kept {
  id: string
  part: PlanPart
  agent: AgentKind
  at: number
  changes: Change[]
  /** Screens it made (null) or changed, as the list had them. */
  screens: { name: string; before: Screen | null }[]
  made: Made[]
  added_tasks: string[]
  warnings: string[]
  /** What the plan remembered of the part's sources. */
  from: { reqs_from: string; tasks_from: string; ran_from: string; ran_at: number }
}

const Kept = {
  from(raw: unknown): Kept {
    const f = fields(raw)
    const from = fields(f.from)
    return {
      id: str(f.id), part: str(f.part) as PlanPart, agent: str(f.agent) as AgentKind, at: num(f.at, 0),
      changes: list(f.changes, (item) => {
        const c = fields(item)
        return { path: str(c.path), before: optStr(c.before), after: optStr(c.after) }
      }),
      screens: list(f.screens, (item) => {
        const s = fields(item)
        return { name: str(s.name), before: s.before ? Screen.from(s.before) : null }
      }),
      made: list(f.made, (item) => {
        const m = fields(item)
        return { title: str(m.title, ''), output: (m.output ?? null) as Output | null, is_new: m.is_new === true }
      }),
      added_tasks: strs(f.added_tasks), warnings: strs(f.warnings),
      from: { reqs_from: str(from.reqs_from, ''), tasks_from: str(from.tasks_from, ''), ran_from: str(from.ran_from, ''), ran_at: num(from.ran_at, 0) }
    }
  }
}

const read = (raw: unknown): Kept[] => list(raw, Kept.from)
const rootOf = (store: Store): string => path.dirname(store.root())
const textOf = (file: string): string | null => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

const isStep = (part: PlanPart): part is Step => pipeline.Step.all().includes(part as Step)

/** The files whose texts a part of the plan is made of. */
const FILES: Partial<Record<PlanPart, string>> = { intent: '.cosmo/intent.md', requirements: '.cosmo/requirements.json' }

/** Remembers how things are now, for `keep` once an agent changed them. */
export function before(store: Store, files: readonly string[]): (made: Omit<Kept, 'id' | 'at' | 'changes' | 'screens' | 'added_tasks' | 'from'>) => void {
  const root = rootOf(store)
  const texts = new Map(files.map((file) => [file, textOf(path.join(root, file))]))
  const known = new Map(screens.list(store).map((screen) => [screen.name, { screen, html: textOf(screens.htmlPath(store, screen.name)) }]))
  const had = new Set(tasks.load(store).map(({ id }) => id))
  const st = pipeline.state(store)
  return (made) => {
    const moved = screens.list(store).filter((screen) => (known.get(screen.name)?.screen.updated ?? -1) !== screen.updated)
    const pages = moved.map(({ name }) => ({ path: path.relative(root, screens.htmlPath(store, name)), before: known.get(name)?.html ?? null }))
    const changes = [...[...texts].map(([file, text]) => ({ path: file, before: text })), ...pages]
      .map((change) => ({ ...change, after: textOf(path.join(root, change.path)) })).filter((change) => change.before !== change.after)
    const { ran_from, ran_at } = isStep(made.part) ? PipelineState.step(st, made.part) : { ran_from: '', ran_at: 0 }
    const kept: Kept = {
      ...made, id: `${made.part}-${Date.now()}`, at: Math.floor(Date.now() / 1000), changes,
      screens: moved.map(({ name }) => ({ name, before: known.get(name)?.screen ?? null })),
      added_tasks: tasks.load(store).filter(({ id }) => !had.has(id)).map(({ id }) => id), from: { reqs_from: st.reqs_from, tasks_from: st.tasks_from, ran_from, ran_at }
    }
    if (!kept.changes.length && !kept.added_tasks.length) return
    // What was there of this part is looked at together with the new work, but only the new work can be taken back.
    store.updateJson(FILE, read, (all) => void all.splice(0, all.length, ...all.filter(({ part }) => part !== made.part), kept))
  }
}

/** What waits for the user's look, with what is different by now. */
export function reviews(store: Store): PlanReview[] {
  return store.readJson(FILE, read).map((kept) => {
    const root = rootOf(store)
    const own = kept.changes.find((change) => change.path === FILES[kept.part])
    const differences = kept.part === 'requirements' && own ? compare(own.before, pipeline.requirements(store)) : { added: [], changed: [], removed: [] }
    const there = kept.added_tasks.length ? new Set(tasks.load(store).map(({ id }) => id)) : null
    return {
      id: kept.id, part: kept.part, agent: kept.agent, at: kept.at, before: kept.part === 'intent' ? (own?.before ?? null) : null,
      ...differences, ...(there && { added: kept.added_tasks.filter((id) => there.has(id)) }), made: kept.made, warnings: kept.warnings,
      touched: kept.changes.some((change) => textOf(path.join(root, change.path)) !== change.after)
    }
  })
}

function compare(before: string | null, now: readonly Requirement[]): Pick<PlanReview, 'added' | 'changed' | 'removed'> {
  const old = new Map(parse(before).map((r) => [r.id, r]))
  const says = ({ kind, priority, text, acceptance }: Requirement): string => JSON.stringify([kind, priority, text, acceptance])
  return {
    added: now.filter(({ id }) => !old.has(id)).map(({ id }) => id),
    changed: now.flatMap((r) => (old.has(r.id) && says(old.get(r.id)!) !== says(r) ? [old.get(r.id)!] : [])),
    removed: [...old.values()].filter(({ id }) => !now.some((r) => r.id === id))
  }
}

function parse(text: string | null): Requirement[] {
  try {
    return text === null ? [] : list(JSON.parse(text), Requirement.from)
  } catch {
    return []
  }
}

/** The user is content with it. */
export const approve = (store: Store, id: string): void => void store.updateJson(FILE, read, (all) => void all.splice(0, all.length, ...all.filter((kept) => kept.id !== id)))

/** Puts everything back as it was before the agent. Tasks somebody works on stay. Returns the paths that changed. */
export function takeBack(store: Store, id: string): string[] {
  const kept = store.readJson(FILE, read).find((one) => one.id === id)
  if (!kept) return []
  const root = rootOf(store)
  for (const { name, before } of kept.screens) {
    const page = kept.changes.find(({ path: file }) => path.join(root, file) === screens.htmlPath(store, name))
    if (before === null) screens.delete_(store, name)
    else if (page?.before !== null && page) screens.save(store, before, page.before)
  }
  for (const { path: file, before } of kept.changes) {
    if (kept.screens.some(({ name }) => screens.htmlPath(store, name) === path.join(root, file))) continue
    if (before === null) fs.rmSync(path.join(root, file), { force: true })
    else replaceFile(path.join(root, file), before)
  }
  const { from, part } = kept
  for (const task of tasks.load(store)) if (kept.added_tasks.includes(task.id) && task.status === 'todo') tasks.remove(store, task.id)
  pipeline.updateState(store, (st) => {
    if (part === 'requirements' || part === 'intent') st.reqs_from = from.reqs_from
    if (part === 'tasks') st.tasks_from = from.tasks_from
    if (isStep(part)) Object.assign(PipelineState.stepMut(st, part), { ran_from: from.ran_from, ran_at: from.ran_at })
  })
  approve(store, id)
  return [...kept.changes.map((change) => change.path), ...(kept.added_tasks.length ? ['.cosmo/tasks.json'] : [])]
}
