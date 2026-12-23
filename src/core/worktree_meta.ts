/**
 * What Cosmo keeps about each worktree beside git's own list: a name the user gave it, the checkpoint comment and card status agents
 * set with `cosmo worktree set`, pin, mute, the parent workspace, where it came from, and whether one Cosmo did not create is shown.
 * Also the repository's policy for running setup scripts. It is the user's own view, so it stays out of git.
 */
import path from 'node:path'
import { mainRepository, repository } from './git'
import { now } from './model'
import { readJson, type Store } from './store'
import { bool, fields, mapOf, num, oneOf, optNum, optStr, str } from './util/fields'
import { FileCache } from './util/file_cache'
import { canonical, comparable } from './util/paths'

const FILE = 'worktrees/meta.json'

/** The built-in card statuses, in lane order. Agents may also set an id of their own. */
export const STATUSES = ['todo', 'in-progress', 'in-review', 'completed'] as const

const ORIGINS = ['app', 'cli', 'pr'] as const
const POLICIES = ['run', 'ask', 'skip'] as const

/** Who created a worktree: the app, the `cosmo` command, or the app from a pull request. */
export type Origin = (typeof ORIGINS)[number]

/** Whether setup scripts run in a new worktree. */
export type SetupPolicy = (typeof POLICIES)[number]
export const SetupPolicy = { ALL: POLICIES }

export interface Meta {
  /** The name the user gave it, kept when its branch changes; null: named after its branch. */
  name: string | null
  /** Its branch name was generated: such a branch may be renamed, never a typed one. */
  generated: boolean
  /** The checkpoint comment (first line: what just happened). */
  comment: string
  comment_at: number
  /** The card status: one of `STATUSES`, or an id of an agent's own. */
  status: string | null
  pinned: boolean
  /** No toasts or sounds from here; the unread dot still shows. */
  muted: boolean
  /** The parent workspace's key (only nests it in the sidebar). */
  parent: string | null
  origin: Origin | null
  /** For a worktree Cosmo did not create: shown or hidden. */
  shown: boolean | null
  focused_at: number
  /** The pull request it was created from. */
  pr: number | null
}

export const Meta = {
  from(raw: unknown): Meta {
    const f = fields(raw)
    return {
      name: optStr(f.name),
      generated: bool(f.generated, false),
      comment: str(f.comment, ''),
      comment_at: num(f.comment_at, 0),
      status: optStr(f.status),
      pinned: bool(f.pinned, false),
      muted: bool(f.muted, false),
      parent: optStr(f.parent),
      origin: ORIGINS.find((o) => o === f.origin) ?? null,
      shown: typeof f.shown === 'boolean' ? f.shown : null,
      focused_at: num(f.focused_at, 0),
      pr: optNum(f.pr)
    }
  },
  default: (): Meta => Meta.from(undefined)
}

const NOTHING = Object.freeze(Meta.default())

/** Only what differs from the defaults: that is all the file holds. */
const set = (meta: Meta): [string, unknown][] => Object.entries(meta).filter(([name, value]) => value !== NOTHING[name as keyof Meta])

/** The whole file. */
export class MetaFile {
  setup: SetupPolicy = 'run'
  worktrees = new Map<string, Meta>()

  static from(raw: unknown): MetaFile {
    const f = fields(raw)
    const file = new MetaFile()
    // A policy of a newer version asks: the careful reading of one this version does not know.
    if (f.setup !== undefined) file.setup = oneOf(f.setup, POLICIES, 'ask')
    file.worktrees = mapOf(Meta.from)(f.worktrees)
    return file
  }

  /** The details of a worktree (a copy: change them with `update`). */
  get(worktree: string): Meta {
    return { ...(this.worktrees.get(key(worktree)) ?? NOTHING) }
  }

  /** The keys of the worktrees right under `parent`. */
  children(parent: string): string[] {
    const wanted = key(parent)
    return [...this.worktrees].filter(([, meta]) => meta.parent === wanted).map(([child]) => child)
  }

  /** The keys of every worktree nested under `parent`. */
  descendants(parent: string): string[] {
    const children = Map.groupBy(this.worktrees, ([, meta]) => meta.parent)
    const root = key(parent)
    // A set keeps the order things are added in, and iterating it reaches what is added on the way.
    const found = new Set([root])
    for (const at of found) for (const [child] of children.get(at) ?? []) found.add(child)
    found.delete(root)
    return [...found]
  }

  /** Whether making `parent` the parent of `child` would close a loop. */
  wouldCycle(child: string, parent: string): boolean {
    return key(child) === key(parent) || this.descendants(child).includes(key(parent))
  }

  toJSON(): unknown {
    const kept = [...this.worktrees].map(([worktree, meta]) => [worktree, set(meta)] as const).filter(([, values]) => values.length)
    kept.sort(([a], [b]) => (a < b ? -1 : 1))
    return { setup: this.setup, worktrees: Object.fromEntries(kept.map(([worktree, values]) => [worktree, Object.fromEntries(values)])) }
  }
}

/** A worktree path as the file keys it. */
export const key = comparable

const files = new FileCache<MetaFile>((file) => readJson(file, MetaFile.from), new MetaFile())

/** The file as it is now, shared between callers: to change it, use `update` or `updateFile`. */
export const load = (store: Store): MetaFile => files.get(store.path(FILE))

/** Change the whole file (repository settings, several worktrees at once), under its lock. */
export const updateFile = <R>(store: Store, change: (file: MetaFile) => R): R => store.updateJson(FILE, MetaFile.from, change)

/** Change one worktree's details; the app and `cosmo worktree set` never lose each other's changes. */
export const update = <R>(store: Store, worktree: string, change: (meta: Meta) => R): R =>
  updateFile(store, (file) => {
    const meta = file.get(worktree)
    const result = change(meta)
    file.worktrees.set(key(worktree), meta)
    return result
  })

/** Change the same detail of several worktrees at once. */
export const updateEach = (store: Store, worktrees: readonly string[], change: (meta: Meta) => void): void =>
  updateFile(store, (file) => {
    for (const worktree of worktrees) {
      const meta = file.get(worktree)
      change(meta)
      file.worktrees.set(key(worktree), meta)
    }
  })

/** Drop a deleted worktree's details; its children stay, without a parent. */
export const forget = (store: Store, worktree: string): void =>
  updateFile(store, (file) => {
    const gone = key(worktree)
    file.worktrees.delete(gone)
    for (const meta of file.worktrees.values()) if (meta.parent === gone) meta.parent = null
  })

/** Whether notices of a session working in `cwd` are muted. */
export function mutedAt(store: Store, cwd: string): boolean {
  const place = `${key(cwd)}/`
  return [...load(store).worktrees].some(([worktree, meta]) => meta.muted && place.startsWith(`${worktree}/`))
}

/** A worktree's name: the one the user gave it, else its branch, else its folder. */
export const displayName = (meta: Meta, branch: string | null, worktree: string): string =>
  meta.name?.trim() || branch || path.basename(worktree) || worktree

/** Longest id of a custom status. */
const MAX_STATUS = 32

const ALIASES: Record<string, (typeof STATUSES)[number]> = {
  todo: 'todo',
  'to-do': 'todo',
  'in-progress': 'in-progress',
  progress: 'in-progress',
  doing: 'in-progress',
  'in-review': 'in-review',
  review: 'in-review',
  completed: 'completed',
  complete: 'completed',
  done: 'completed'
}

/** A status as typed on the command line: a built-in one under any of its names, else an id of its own (words joined by `-`). */
export function parseStatus(text: string): string | null {
  const id = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, MAX_STATUS).replace(/-$/, '')
  return ALIASES[id] ?? (id || null)
}

export { now }

/** The main checkout of the repository `dir` is in; null outside git. */
export function mainCheckout(dir: string): string | null {
  const top = worktreeOf(dir)
  return top && (mainRepository(path.join(top, '.git')) ?? top)
}

/** The worktree `dir` is in (its top folder); null outside git. */
export const worktreeOf = (dir: string): string | null => repository(canonical(dir))?.top ?? null
