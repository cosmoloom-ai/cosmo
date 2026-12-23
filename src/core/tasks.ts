import { Seat } from './crew'
import { newId, now } from './model'
import { type Store, tryReadJson } from './store'
import { bool, fields, listOf, num, oneOf, optStr, str, strs } from './util/fields'
import { removeWhere } from './util/lists'

/** The task board: `.cosmo/tasks.json`. Agents change the same file through `cosmo task`. */
export type TaskStatus = (typeof STATUSES)[number]
const STATUSES = ['todo', 'doing', 'review', 'done'] as const

export const TaskStatus = {
  ALL: STATUSES,
  from: (raw: unknown): TaskStatus => oneOf(raw, STATUSES, 'todo'),
  /** Its text's key in the locales. */
  key: (status: TaskStatus): string => `status.${status}`
}

/** Where a task's agent works: a git worktree and branch of its own (outside the repository), or the main checkout. */
export type Placement = 'worktree' | 'main'

export const Placement = {
  default: (): Placement => 'worktree',
  from: (raw: unknown): Placement => oneOf(raw, ['worktree', 'main'], 'worktree')
}

/** Something that has to be true when the task is done. */
export interface Criterion {
  text: string
  /** Somebody checked it. */
  met: boolean
}

const Criterion = {
  from: (raw: unknown): Criterion => {
    const f = fields(raw)
    return { text: str(f.text, ''), met: bool(f.met, false) }
  }
}

export interface Task {
  id: string
  title: string
  detail: string
  status: TaskStatus
  criteria: Criterion[]
  /** Ids of the tasks that come before it. */
  needs: string[]
  /** Ids of the requirements it implements (`R-003`). */
  requirements: string[]
  /** The crew that takes it; null: a single agent. */
  crew: string | null
  /** The single agent (with model, effort, permission); null: the default one. */
  agent: Seat | null
  placement: Placement
  /** Where it came from, e.g. `issue #42`. */
  source: string | null
  created: number
  updated: number
}

export const Task = {
  new_(title: string, detail: string): Task {
    const time = now()
    return {
      id: newId('t'), title, detail, status: 'todo', criteria: [], needs: [], requirements: [], crew: null, agent: null, placement: 'worktree', source: null, created: time, updated: time
    }
  },

  from(raw: unknown): Task {
    const f = fields(raw)
    return {
      id: str(f.id, ''),
      title: str(f.title, ''),
      detail: str(f.detail, ''),
      status: TaskStatus.from(f.status),
      criteria: listOf(Criterion.from)(f.criteria).filter((c) => c.text.trim()),
      needs: strs(f.needs),
      requirements: strs(f.requirements),
      crew: optStr(f.crew),
      agent: f.agent ? Seat.from(f.agent) : null,
      placement: Placement.from(f.placement),
      source: optStr(f.source),
      created: num(f.created, 0),
      updated: num(f.updated, 0)
    }
  }
}

const FILE = 'tasks.json'
const read = listOf(Task.from)

export const load = (store: Store): Task[] => store.readJson(FILE, read)
/** Throws when there is a list that cannot be read, so that it is not taken for an empty one. */
export const tryLoad = (store: Store): Task[] => tryReadJson(store.path(FILE), read)

/** Change the list as it is on disk now; never write back one read earlier. */
export const update = <R>(store: Store, change: (all: Task[]) => R): R => store.updateJson(FILE, read, change)

/** Add a task and return it as stored: its id is made unique, and tasks added within one second keep their order. */
export function add(store: Store, task: Task): Task {
  return update(store, (all) => {
    const taken = new Set(all.map((t) => t.id))
    const created = all.reduce((latest, t) => Math.max(latest, t.created + 1), task.created)
    const added = { ...task, created, updated: Math.max(task.updated, created) }
    while (!added.id.trim() || taken.has(added.id)) added.id = newId('t')
    all.push(added)
    return added
  })
}

/** Change one task; throws for an unknown id. */
export function edit(store: Store, id: string, change: (task: Task) => void): Task {
  return update(store, (all) => {
    const task = all.find((t) => t.id === id)
    if (!task) throw new Error(`no task with id \`${id}\` in .cosmo/tasks.json`)
    change(task)
    task.updated = now()
    return task
  })
}

/** Replace the task with this one's id, or add it. */
export function upsert(store: Store, task: Task): void {
  update(store, (all) => {
    const at = all.findIndex((t) => t.id === task.id)
    if (at < 0) all.push(task)
    else all[at] = { ...task, updated: now() }
  })
}

/** Nothing happens when the task was deleted meanwhile. */
export function setStatus(store: Store, id: string, status: TaskStatus): void {
  update(store, (all) => {
    const task = all.find((t) => t.id === id)
    if (task && task.status !== status) Object.assign(task, { status, updated: now() })
  })
}

/** Give tasks to a crew or to one agent; neither: the default agent. */
export function assign(store: Store, ids: string[], crew: string | null, agent: Seat | null): void {
  update(store, (all) => {
    for (const task of all) if (ids.includes(task.id)) Object.assign(task, { crew, agent: crew === null ? agent : null, updated: now() })
  })
}

/** Puts tasks before the task `before` (null: at the end of their column), and into the column `status`. */
export function move(store: Store, ids: readonly string[], status: TaskStatus, before: string | null): void {
  update(store, (all) => {
    const moved = all.filter((task) => ids.includes(task.id))
    for (const task of moved) if (task.status !== status) Object.assign(task, { status, updated: now() })
    removeWhere(all, (task) => ids.includes(task.id))
    const at = all.findIndex((task) => task.id === before)
    all.splice(at < 0 ? all.length : at, 0, ...moved)
  })
}

/** Whether `task` comes after `id` already, so that `id` may not wait for it. */
export function comesAfter(task: string, id: string, all: readonly Task[], seen = new Set<string>()): boolean {
  if (task === id) return true
  if (seen.has(task)) return false
  seen.add(task)
  return (all.find((one) => one.id === task)?.needs ?? []).some((need) => comesAfter(need, id, all, seen))
}

/** Takes a task away, and with it out of what others wait for. */
export function remove(store: Store, id: string): void {
  update(store, (all) => {
    removeWhere(all, (t) => t.id === id)
    for (const task of all) if (task.needs.includes(id)) task.needs = task.needs.filter((need) => need !== id)
  })
}
