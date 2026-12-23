import { commitFact } from '../commit_facts'
import { checkoutState, currentBranch, isCosmoState, linesOf, readBounded } from '../git'
import { behindPatchEquivalent, inIndex, isConflict, operation, type Operation } from '../git_ops'

/** The branch that a branch follows, and the distance to it. */
export interface Upstream {
  /** `origin/cosmo/fix-login`. */
  name: string
  ahead: number
  behind: number
}

/** What the panel decides its action from. */
export interface BranchState {
  /** null: detached. */
  branch: string | null
  /** Uncommitted files, without Cosmo's own. */
  changes: number
  /** Files with staged changes. */
  staged: number
  /** Unmerged files. */
  conflicts: number
  operation: Operation | null
  /** Diverged, and the upstream's own commits are only copies of ours. */
  force_lease: boolean
  /** null for a branch that was never pushed. */
  upstream: Upstream | null
  /** Where an unpushed branch goes: `origin`, else the first remote. */
  remote: string | null
  /** The repository's default base. */
  base: string | null
  /** Commits that are not on `base`. */
  ahead_of_base: number
}

export const BranchState = {
  /** The base's name on the host (`origin/main` → `main`). */
  baseBranch: (s: BranchState): string | null => (s.base === null ? null : normalizeBaseRef(s.base) || null),
  /** Checked out on the base itself. */
  onBase: (s: BranchState): boolean => s.branch !== null && s.branch === BranchState.baseBranch(s)
}

/** Where a checkout stands; the default base comes from the main checkout `root`. Throws when git cannot tell: that is not "clean". */
export async function branchState(cwd: string, root: string): Promise<BranchState> {
  const [{ head, branch, upstream, ahead, behind, changes }, remotes, base] = await Promise.all([checkoutState(cwd), remotesOf(cwd), defaultBase(root)])
  const files = changes.filter((c) => !isCosmoState(c.path))
  const follows: Upstream | null = upstream !== null && ahead !== null && behind !== null ? { name: upstream, ahead, behind } : null
  return {
    branch,
    changes: files.length,
    staged: files.filter(inIndex).length,
    conflicts: files.filter((c) => isConflict(c.code)).length,
    operation: operation(cwd),
    force_lease: follows !== null && follows.ahead > 0 && follows.behind > 0 && (await behindPatchEquivalent(cwd)),
    upstream: follows,
    remote: remotes.includes('origin') ? 'origin' : (remotes[0] ?? null),
    base: base?.name ?? null,
    ahead_of_base: base && head ? await commitsBetween(cwd, base.commit, head) : 0
  }
}

const remotesOf = async (cwd: string): Promise<string[]> => linesOf(await readBounded(cwd, ['remote']))

const commitsBetween = async (cwd: string, base: string, head: string): Promise<number> =>
  base === head ? 0 : Number(await commitFact(cwd, 'rev-list', '--count', `${base}..${head}`))

/**
 * The branch new work starts from and pull requests go to: what `origin/HEAD` names, else the first of `origin/main`, `origin/master`,
 * `main`, `master`; without any remote also `init.defaultBranch`, else the branch of the main checkout, `root`.
 */
export const defaultBaseRef = async (root: string): Promise<string | null> => (await defaultBase(root))?.name ?? null

interface Base {
  name: string
  commit: string
}

const CANDIDATES = ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']

async function defaultBase(root: string): Promise<Base | null> {
  const found = await commitsOf(root, ['refs/remotes/origin/HEAD', ...CANDIDATES])
  const usual = found.get('refs/remotes/origin/HEAD') ?? CANDIDATES.map((ref) => found.get(ref)).find((base) => base)
  if (usual) return usual
  if ((await remotesOf(root)).length) return null
  const [configured, current] = await Promise.all([readBounded(root, ['config', '--get', 'init.defaultBranch']).catch(() => ''), currentBranch(root)])
  const refs = [configured.trim(), current ?? ''].filter(Boolean).map((branch) => `refs/heads/${branch}`)
  const local = await commitsOf(root, refs)
  return refs.map((ref) => local.get(ref)).find((base) => base) ?? null
}

/** The refs that exist, with the commit and the short name of what each stands for. A symbolic one whose target is gone is not there. */
async function commitsOf(root: string, refs: string[]): Promise<Map<string, Base>> {
  if (!refs.length) return new Map()
  const out = await readBounded(root, ['for-each-ref', '--format=%(refname)%00%(symref)%00%(objectname)', ...refs])
  const rows = linesOf(out).map((line) => line.split('\0') as [ref: string, target: string, commit: string])
  return new Map(rows.map(([ref, target, commit]) => [ref, { name: (target || ref).replace(/^refs\/(heads|remotes)\//, ''), commit }]))
}

/** A base as the host names it: `origin/main` and `refs/heads/main` → `main`. */
export const normalizeBaseRef = (ref: string): string =>
  ref.trim().replace(/^(refs\/heads\/|refs\/remotes\/[^/]*\/?|origin\/|upstream\/)/, '')
