import { mapLimit } from '../util/async'
import { linesOf, readBounded, safeRev } from './read'

export interface Ref {
  /** `feature/x`, `origin/feature/x`, `v1.2`. */
  name: string
  /** The commit. */
  hash: string
  /** When it was made, Unix seconds. */
  time: number
}

/** Newest first. */
export interface Refs {
  branches: Ref[]
  /** Remote-tracking branches, without `origin/HEAD`. */
  remotes: Ref[]
  tags: Ref[]
}

const GROUPS = { 'refs/heads/': 'branches', 'refs/remotes/': 'remotes', 'refs/tags/': 'tags' } as const

/** Every branch and tag, in one question. */
export async function refs(dir: string): Promise<Refs> {
  const format = '--format=%(symref)%00%(objectname)%00%(*objectname)%00%(creatordate:unix)%00%(refname)'
  const out = await readBounded(dir, ['for-each-ref', '--sort=-creatordate', format, ...Object.keys(GROUPS)])
  const all: Refs = { branches: [], remotes: [], tags: [] }
  for (const line of linesOf(out)) {
    const [symref, object, peeled, time, full = ''] = line.split('\0')
    const group = Object.keys(GROUPS).find((prefix) => full.startsWith(prefix)) as keyof typeof GROUPS | undefined
    if (group && !symref) all[GROUPS[group]].push({ name: full.slice(group.length), hash: peeled || object!, time: Number(time) || 0 })
  }
  return all
}

/** The names of the local branches, newest first; none where git cannot say. */
export async function branches(dir: string): Promise<string[]> {
  const all = await refs(dir).catch(() => null)
  return all?.branches.map((b) => b.name) ?? []
}

export interface BranchInfo {
  name: string
  /** Commits only on this branch. */
  ahead: number
  /** Commits only on the base. */
  behind: number
  current: boolean
}

/** Local branches with their distance from `base`, the base first, then by name. */
export async function branchInfos(dir: string, base: string): Promise<BranchInfo[]> {
  const ask = (field: string): Promise<string> => readBounded(dir, ['for-each-ref', '--sort=refname', `--format=%(HEAD)%00%(refname)%00${field}`, 'refs/heads/'])
  const read = (out: string): BranchInfo[] =>
    linesOf(out).map((line) => {
      const [head, full = '', counts = ''] = line.split('\0')
      const [ahead, behind] = counts.split(' ').map(Number)
      return { name: full.slice('refs/heads/'.length), ahead: ahead || 0, behind: behind || 0, current: head === '*' }
    })
  let infos: BranchInfo[]
  try {
    infos = read(await ask(`%(ahead-behind:${base})`))
  } catch {
    // Before git 2.41 (or without such a base) each branch is a question of its own.
    infos = await mapLimit(read(await ask('').catch(() => '')), 4, async (info) => ({ ...info, ...(await aheadBehind(dir, base, info.name)) }))
  }
  return [...infos.filter((b) => b.name === base), ...infos.filter((b) => b.name !== base)]
}

async function aheadBehind(dir: string, base: string, branch: string): Promise<{ ahead: number; behind: number }> {
  const out = await readBounded(dir, ['rev-list', '--left-right', '--count', `${base}...refs/heads/${branch}`, '--']).catch(() => '')
  const [behind, ahead] = out.trim().split('\t').map(Number)
  return { ahead: ahead || 0, behind: behind || 0 }
}

/** Where HEAD and `rev` forked; null when they share nothing. */
export async function mergeBase(dir: string, rev: string): Promise<string | null> {
  return (await readBounded(dir, ['merge-base', safeRev(rev), 'HEAD']).catch(() => '')).trim() || null
}
