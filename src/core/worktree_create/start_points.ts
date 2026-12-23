import { commitFact } from '../commit_facts'
import { linesOf, readBounded, refs, type Refs } from '../git'
import { NET_LIMIT, run } from '../git_ops'
import { ago } from '../model'
import { reason } from '../util/paths'

export type RefKind = 'local' | 'remote' | 'commit'

/** A row of the "Branch from" picker. */
export interface RefChoice {
  name: string
  kind: RefKind
  /** A commit's subject, or when the branch's last commit was made. */
  detail: string
}

/** Branches are read once for a search, not once per key. */
const KEEP_MS = 10_000
let searched: { root: string; at: number; refs: Promise<Refs>; commit: { hash: string; subject: string } | null } | null = null

function search(root: string): NonNullable<typeof searched> {
  if (searched?.root === root && performance.now() - searched.at < KEEP_MS) return searched
  const found = { root, at: performance.now(), refs: refs(root), commit: null }
  // A failure is not kept.
  found.refs.catch(() => {
    if (searched === found) searched = null
  })
  return (searched = found)
}

/** What a worktree can start from: the branches with `query` in their name (local before remote, the newest first), and the commit it is the hash of. */
export async function searchRefs(root: string, query: string): Promise<RefChoice[]> {
  const text = query.trim().toLowerCase()
  const now = search(root)
  const { branches, remotes } = await now.refs
  const choices = (list: Refs['branches'], kind: RefKind): RefChoice[] => {
    const matching = list.filter(({ name }) => name.toLowerCase().includes(text))
    const starting = matching.filter(({ name }) => name.toLowerCase().startsWith(text))
    return [...new Set([...starting, ...matching])].map(({ name, time }) => ({ name, kind, detail: ago(time) }))
  }
  const found = [...choices(branches, 'local'), ...choices(remotes, 'remote')]
  if (/^[0-9a-f]{4,64}$/.test(text)) {
    if (!now.commit?.hash.startsWith(text)) now.commit = await commitNamed(root, text)
    if (now.commit) found.unshift({ name: now.commit.hash.slice(0, 12), kind: 'commit', detail: now.commit.subject })
  }
  return found
}

async function commitNamed(root: string, text: string): Promise<{ hash: string; subject: string } | null> {
  const out = await commitFact(root, 'log', '-1', '--format=%H%x00%s', `${text}^{commit}`).catch(() => '')
  const [hash, subject] = out.trimEnd().split('\0')
  return hash && subject !== undefined ? { hash, subject } : null
}

/** Whether the repository has a ref; throws when git cannot tell. */
export const hasBranch = async (root: string, branch: string): Promise<boolean> =>
  (await readBounded(root, ['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`])).trim() === `refs/heads/${branch}`

/** The remote whose branch `ref` names (`origin/feature` → `origin`, `feature`); null for anything else. */
export async function remoteBranch(root: string, ref: string): Promise<[remote: string, branch: string] | null> {
  const remote = linesOf(await readBounded(root, ['remote'])).find((name) => ref.startsWith(`${name}/`))
  return remote ? [remote, ref.slice(remote.length + 1)] : null
}

/** Fetch a start point that is a remote's branch, so that the worktree starts from its present tip. */
export async function fetchStart(root: string, from: string, signal: AbortSignal): Promise<void> {
  const named = await remoteBranch(root, from)
  if (!named || (await hasBranch(root, from))) return
  const [remote, branch] = named
  try {
    await run(root, ['fetch', '--quiet', '--end-of-options', remote, branch], { limit: NET_LIMIT, brief: true, signal })
  } catch (e) {
    throw new Error(`git fetch ${remote} ${branch} failed: ${reason(e)}`, { cause: e })
  }
}
