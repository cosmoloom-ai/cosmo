import type { Comparison, Places, ResetMode, StashRow } from '../../shared/git'
import { branchInfos, checkoutState, type Commit, log, refs, samePath } from '../git'
import { type DiffLine, parseDiff } from '../git/diff'
import { type ChangedFile, parseFiles } from '../git/changes'
import { allButCosmo, linesOf, readBounded, safeRev } from '../git/read'
import { run } from '../git_ops'
import { userAsked } from '../git_trust'
import { defaultBaseRef } from '../source_control'
import { list as worktrees } from '../worktrees'
import { distance } from '../commit_facts'
import { assignLanes } from '../git/history'

/** Branches, remote branches, tags and stashes of a checkout. */
export async function places(top: string, root: string): Promise<Places> {
  const [all, state, base, trees, stashes] = await Promise.all([refs(top), checkoutState(top, { untracked: 'normal' }), defaultBaseRef(root), worktrees(root), stashList(top)])
  const infos = new Map((await branchInfos(top, base ?? 'HEAD')).map((info) => [info.name, info]))
  const elsewhere = new Map(trees.filter((tree) => tree.branch !== null && !samePath(tree.path, top)).map((tree) => [tree.branch!, tree.path]))
  return {
    current: state.branch, head: state.head, base,
    branches: all.branches.map(({ name, hash, time }) => ({
      name, hash, time, ahead: infos.get(name)?.ahead ?? 0, behind: infos.get(name)?.behind ?? 0, current: name === state.branch, worktree: elsewhere.get(name) ?? null
    })),
    remotes: all.remotes, tags: all.tags, stashes
  }
}

// ---- stashes ----

async function stashList(top: string): Promise<StashRow[]> {
  const out = await readBounded(top, ['stash', 'list', '--format=%gd%x1f%H%x1f%ct%x1f%gs']).catch(() => '')
  return linesOf(out).map((line) => {
    const [ref = '', hash = '', time, message = ''] = line.split('\x1f')
    // Git writes the branch before what the user called it.
    return { ref, hash, time: Number(time) || 0, message: message.replace(/^(WIP on|On) [^:]+: /, '') }
  })
}

/** Put the changes away, new files too; false when there was nothing to put away. */
export const stashSave = (top: string, message: string): Promise<boolean> =>
  userAsked(async () => {
    const newest = async (): Promise<string | undefined> => (await stashList(top))[0]?.hash
    const before = await newest()
    await run(top, ['stash', 'push', '--include-untracked', ...(message.trim() ? ['-m', message.trim()] : []), ...(await allButCosmo(top))])
    return (await newest()) !== before
  })

/** `pop` also takes it off the list, unless it conflicts. */
export const stashTake = (top: string, stash: StashRow, how: 'apply' | 'pop'): Promise<void> =>
  userAsked(async () => void (await run(top, ['stash', how, await stashRef(top, stash)])))

/** Take a stash off the list; the way back is its commit, which git keeps for some weeks. */
export const stashDrop = (top: string, stash: StashRow): Promise<() => Promise<void>> =>
  userAsked(async () => {
    await run(top, ['stash', 'drop', await stashRef(top, stash)])
    return () => userAsked(async () => void (await run(top, ['stash', 'store', '-m', stash.message, stash.hash])))
  })

/** Its place in the list now: another one may have come before it. */
async function stashRef(top: string, { hash }: StashRow): Promise<string> {
  const now = (await stashList(top)).find((one) => one.hash === hash)
  if (!now) throw new Error('this stash is gone')
  return now.ref
}

// ---- history ----

/** The latest commits, of everything or of what leads to `ref`. */
export async function history(top: string, ref: string | null, limit: number): Promise<Commit[]> {
  if (ref === null) return log(top, limit)
  return laidOut(top, ['--topo-order', `-n${limit}`, safeRev(ref)])
}

async function laidOut(top: string, what: string[]): Promise<Commit[]> {
  const out = await readBounded(top, ['log', '--pretty=format:%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s', ...what, '--'])
  const commits = linesOf(out).map((line): Commit => {
    const [hash = '', parents = '', author = '', time, names = '', subject = ''] = line.split('\x1f')
    return { hash, parents: parents.split(' ').filter(Boolean), author, time: Number(time) || 0, refs: names, subject, lane: 0, through: [], parent_lanes: [] }
  })
  assignLanes(commits)
  return commits
}

const MOST_COMPARED = 500

/** What `to` has that `from` has not, as a pull request from one into the other would show it. */
export async function compare(top: string, from: string, to: string): Promise<Comparison> {
  const [a, b] = await Promise.all([from, to].map(async (rev) => (await readBounded(top, ['rev-parse', '--verify', `${safeRev(rev)}^{commit}`])).trim()))
  const [commits, out, { behind }] = await Promise.all([
    laidOut(top, ['--topo-order', `-n${MOST_COMPARED}`, `${a}..${b}`]),
    readBounded(top, ['diff', '--raw', '--numstat', '-z', '-M', `${a}...${b}`, '--']),
    distance(top, a!, b!)
  ])
  return { commits, files: parseFiles(out), behind }
}

export const compareDiff = async (top: string, from: string, to: string, { path, old_path }: Pick<ChangedFile, 'path' | 'old_path'>): Promise<DiffLine[]> =>
  parseDiff(await readBounded(top, ['--literal-pathspecs', 'diff', '-M', `${safeRev(from)}...${safeRev(to)}`, '--', ...(old_path ? [old_path, path] : [path])]))

/** Move the branch to another commit. Returns the way back; `null` after a hard one with changes, which cannot be brought back. */
export const reset = (top: string, rev: string, mode: ResetMode): Promise<(() => Promise<void>) | null> =>
  userAsked(async () => {
    const before = await checkoutState(top)
    await run(top, ['reset', '-q', `--${mode}`, safeRev(rev), '--'])
    const { head } = await checkoutState(top, { untracked: 'normal' })
    const lost = mode === 'hard' && before.changes.some(({ code }) => code !== '??')
    if (before.head === null || lost) return null
    return () =>
      userAsked(async () => {
        if ((await checkoutState(top, { untracked: 'normal' })).head !== head) throw new Error('the branch moved since')
        await run(top, ['reset', '-q', mode === 'hard' ? '--keep' : `--${mode}`, before.head!, '--'])
      })
  })

// ---- branches and tags ----

/** Whether git takes `name` for a branch or a tag. */
const checked = async (top: string, kind: 'heads' | 'tags', name: string): Promise<string> => {
  const text = name.trim()
  await readBounded(top, ['check-ref-format', `refs/${kind}/${text}`]).catch(() => {
    throw new Error(`"${text}" cannot be a name in git`)
  })
  if (text.startsWith('-')) throw new Error(`"${text}" cannot be a name in git`)
  return text
}

export const newBranch = (top: string, name: string, from: string | null, go: boolean): Promise<void> =>
  userAsked(async () => {
    const branch = await checked(top, 'heads', name)
    const start = from === null ? [] : [safeRev(from)]
    await run(top, go ? ['switch', '--no-track', '-c', branch, ...start] : ['branch', '--no-track', branch, ...start])
  })

export const renameBranch = (top: string, from: string, to: string): Promise<void> =>
  userAsked(async () => void (await run(top, ['branch', '-m', '--', from, await checked(top, 'heads', to)])))

/** Delete a branch. Without `force` git keeps one with commits that are nowhere else. Returns the way back. */
export const deleteBranch = (top: string, name: string, force: boolean): Promise<() => Promise<void>> =>
  userAsked(async () => {
    const hash = (await readBounded(top, ['rev-parse', '--verify', `refs/heads/${name}`])).trim()
    await run(top, ['branch', force ? '-D' : '-d', '--', name], { brief: true })
    return () => userAsked(async () => void (await run(top, ['branch', '--no-track', '--', name, hash])))
  })

export const newTag = (top: string, name: string, rev: string, message: string): Promise<void> =>
  userAsked(async () => {
    const tag = await checked(top, 'tags', name)
    await run(top, ['tag', ...(message.trim() ? ['-a', '-m', message.trim()] : []), '--', tag, safeRev(rev)])
  })

export const deleteTag = (top: string, name: string): Promise<() => Promise<void>> =>
  userAsked(async () => {
    // The tag's own object, so a message comes back with it.
    const object = (await readBounded(top, ['rev-parse', '--verify', `refs/tags/${name}`])).trim()
    await run(top, ['tag', '-d', '--', name])
    return () => userAsked(async () => void (await run(top, ['update-ref', `refs/tags/${name}`, object, ''])))
  })
