import { checkoutState, type ChangedFile, mergeBase, samePath } from '../../core/git'
import { repository } from '../../core/git/places'
import { inIndex } from '../../core/git_ops'
import { hasMoved } from '../../core/review/commit'
import { changeParts, changesSince, type Parts } from '../../core/review/parts'
import { type BranchState, BranchState as State, branchState } from '../../core/source_control'
import { mapLimit } from '../../core/util/async'
import { type Changes, type ChangeRow, type ChangesKey, type Checkout, type Counts, type Part, PARTS } from '../../shared/review'
import { text } from '../text'
import type { Git } from './index'
import { nextStep } from './next_step'
import { repositoriesIn } from './repositories'

/** More rows than this of one part say nothing more: a build folder nobody ignored. */
const MOST_ROWS = 5000

/** A checkout in one look: where its branch stands, and its files by part. */
export interface Look {
  top: string
  state: BranchState
  /** The commit the branch started from; null where only what is not committed counts. */
  since: string | null
  parts: Parts
}

/** What the commit button takes. */
export interface CommitPlan {
  files: number
  /** Only these paths; null: what is staged, or everything. */
  only: string[] | null
}

/**
 * Where several sessions share a folder, each commits its own files. What was staged by hand comes first; as git can leave single lines
 * out only of all that is staged, other sessions' staged files are kept out by naming ours.
 */
export function commitPlan(rows: readonly ChangeRow[], run: string | null): CommitPlan {
  const open = rows.filter(({ part }) => part === 'staged' || part === 'changed')
  const own = open.filter(({ by }) => run === null || by.includes(run))
  const [staged, foreign] = [own.filter(({ part }) => part === 'staged'), open.filter((row) => !own.includes(row))]
  const taken = staged.length > 0 ? staged : own
  const files = new Set(taken.map(({ path }) => path)).size
  const isAlone = staged.length > 0 ? !foreign.some(({ part }) => part === 'staged') : foreign.length === 0
  return { files, only: isAlone ? null : [...new Set(taken.flatMap(({ path, old_path }) => (old_path ? [old_path, path] : [path])))] }
}

export class ChangesReader {
  constructor(private readonly git: Git) {}

  /** Read once per change of the checkout, for all who show it. */
  look({ root, cwd }: Checkout): Promise<Look> {
    return this.git.checkouts.read(cwd, 'look', async (top) => {
      if (!repository(cwd)) throw Object.assign(new Error(text('git.not_repo')), { kind: 'no_repository' })
      const [state, status] = await Promise.all([branchState(top, this.git.checkouts.mainOf(root, top)), checkoutState(top)])
      const since = state.base === null || State.onBase(state) ? null : await mergeBase(top, state.base)
      return { top, state, since, parts: await changeParts(top, since, status) }
    })
  }

  async changes({ root, cwd, run, against }: ChangesKey): Promise<Changes> {
    const { ws } = this.git.workspaces.get(root)
    const { top, state, since, parts } = await this.look({ root, cwd })
    // A repository in a task folder goes with the folder, not alone.
    const worktree = this.git.checkouts.mainOf(root, top) === root && !samePath(top, this.git.checkouts.top(root))
    const { authors, by } = this.git.authors.of(root, top)
    const shared = authors.length > 1
    const viewed = await this.git.viewed.of(ws.store, top)
    const row = (part: Part) => ({ path, old_path, code, added, removed }: ChangedFile): ChangeRow =>
      ({ path, old_path, part, code, added, removed, by: shared ? by(path) : [], viewed: viewed.has(path) })
    const lists = against === null ? PARTS.map((part) => parts[part].map(row(part))) : [(await changesSince(top, against)).map(row('committed'))]
    const all = lists.flat()
    const mine = shared ? run : null
    const pull = this.git.pulls.of(root, top, state.branch)
    const moved = worktree && state.branch !== null && state.ahead_of_base === 0 && (await hasMoved(top, state.branch))
    return {
      cwd: top, branch: state.branch, base: since === null ? null : State.baseBranch(state), upstream: state.upstream,
      rows: lists.flatMap((list) => list.slice(0, MOST_ROWS)), cut: lists.reduce((cut, list) => cut + Math.max(0, list.length - MOST_ROWS), 0),
      authors: shared ? authors : [], paused: state.operation, pull: pull.pull,
      ...nextStep(state, pull, { files: against === null ? commitPlan(all, mine).files : state.changes, worktree, moved })
    }
  }

  /** What Commit takes now, for the session `run`. */
  async plan({ root, cwd }: Checkout, run: string | null): Promise<CommitPlan> {
    const { state, parts: { changes } } = await this.fresh({ root, cwd })
    if (state.operation) return { files: changes.length, only: null }
    const { authors, by } = this.git.authors.of(root, this.git.checkouts.top(cwd))
    if (authors.length < 2 || run === null) return { files: changes.length, only: null }
    const rows = changes.flatMap((change): ChangeRow[] => {
      const base = { path: change.path, old_path: change.old_path, code: change.code, added: 0, removed: 0, by: by(change.path), viewed: false }
      return [...(inIndex(change) ? [{ ...base, part: 'staged' as const }] : []), ...(change.code[1] !== ' ' ? [{ ...base, part: 'changed' as const }] : [])]
    })
    return commitPlan(rows, run)
  }

  /** Git's word of this moment, for what the user is about to do. */
  async fresh({ root, cwd }: Checkout): Promise<{ top: string; state: BranchState; parts: Parts['state'] }> {
    const top = this.git.checkouts.top(cwd)
    const [state, parts] = await Promise.all([branchState(top, this.git.checkouts.mainOf(root, top)), checkoutState(top)])
    return { top, state, parts }
  }

  /** Files and lines changed in a folder: since its branch started, or not committed. For a session of a shared folder, its own. */
  async counts({ root, cwd, run }: Checkout & { run: string | null }): Promise<Counts> {
    const inner = await repositoriesIn(this.git.workspaces.get(root).root, cwd)
    if (inner.length > 0) {
      const parts = (await mapLimit(inner, 4, ({ path }) => this.counts({ root, cwd: path, run }).catch(() => null))).filter((part) => part !== null)
      if (parts.length === 0) throw new Error(text('git.not_repo'))
      return sum(parts)
    }
    const { top, parts, since } = await this.look({ root, cwd })
    const files = await this.git.checkouts.read(cwd, 'all', () => (since === null ? Promise.resolve(unique(parts)) : changesSince(top, since)))
    const { authors, by } = this.git.authors.of(root, top)
    const own = run !== null && authors.length > 1 ? files.filter(({ path }) => by(path).includes(run)) : files
    return sum(own.map(({ added, removed }) => ({ files: 1, added, removed })))
  }
}

const sum = (parts: readonly Counts[]): Counts =>
  parts.reduce((all, { files, added, removed }) => ({ files: all.files + files, added: all.added + added, removed: all.removed + removed }), { files: 0, added: 0, removed: 0 })

/** Each uncommitted file once, with the lines of all its parts. */
function unique({ conflict, staged, changed }: Parts): ChangedFile[] {
  const files = new Map<string, ChangedFile>()
  for (const file of [...conflict, ...staged, ...changed]) {
    const known = files.get(file.path)
    files.set(file.path, known ? { ...known, added: known.added + file.added, removed: known.removed + file.removed } : file)
  }
  return [...files.values()]
}
