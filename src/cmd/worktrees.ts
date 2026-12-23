import path from 'node:path'
import * as git from '../core/git'
import * as meta from '../core/worktree_meta'
import { WorktreeConfig, worktreeConfig } from '../core/worktree_setup'
import * as worktrees from '../core/worktrees'
import { AppConfig } from '../core/config'
import { Store } from '../core/store'
import { choice, Usage } from './command'
import type { Context, Words } from './context'
import { folderOf, pathOf } from './paths'

/** The main checkout of the repository the workspace is in. */
const mainCheckout = async (c: Context): Promise<string> => (await worktrees.list(c.root)).find((w) => w.is_main)?.path ?? c.root

export async function list(c: Context): Promise<void> {
  const all = await worktrees.withStatus(await mainCheckout(c))
  const rows = all.map((w) => ({
    path: w.path,
    branch: w.branch,
    head: w.head,
    main: w.is_main,
    locked: w.locked,
    prunable: w.prunable,
    ahead: w.status?.ahead ?? null,
    behind: w.status?.behind ?? null,
    dirty: w.status?.dirty ?? null
  }))
  c.answer(rows, () => {
    for (const w of all) {
      const status = w.status ? `  +${w.status.ahead} -${w.status.behind} ~${w.status.dirty}` : ''
      c.say(`${w.branch ?? '(detached)'}  ${w.path}${w.is_main ? '  (main)' : ''}${status}`)
    }
  })
}

export async function create(c: Context, a: Words & { base: string | null; setup: string | null }): Promise<void> {
  const branch = a.words[0]!
  const setup = choice('--setup', a.setup ?? 'run', ['run', 'skip'])
  const root = await mainCheckout(c)
  // Setup scripts run only in a trusted workspace, as in the app.
  const config = setup === 'skip' ? WorktreeConfig.default() : worktreeConfig(new Store(root))
  const progress = (line: string): void => {
    if (!c.json) c.note(line)
  }
  const folder = await worktrees.create(root, AppConfig.worktreeBase(AppConfig.load()), branch, a.base, config, progress)
  c.answer({ path: folder, branch }, () => c.say(folder))
}

/** By branch, path or folder name. */
export async function remove(c: Context, a: Words & { force: boolean; deleteBranch: boolean }): Promise<void> {
  const key = a.words[0]!
  const root = await mainCheckout(c)
  const all = await worktrees.list(root)
  const found = all.find((w) => w.branch === key || git.samePath(w.path, pathOf(key)) || path.basename(w.path) === key)
  if (!found) throw new Error(`no worktree \`${key}\``)
  const config = worktreeConfig(new Store(root))
  // Asked for: git runs even in a workspace that is not trusted.
  const { branch_kept } = await git.userAsked(() => worktrees.remove(root, found.path, config, a.force, a.deleteBranch))
  c.answer({ removed: found.path, branch_kept }, () => {
    c.say(`Removed ${found.path}`)
    if (branch_kept) c.say(`Branch ${branch_kept} has commits merged nowhere, so it was kept.`)
  })
}

/** The worktree `where` (`active` or nothing: the current folder) is in, and the store of its main checkout. */
async function target(where: string | null): Promise<{ worktree: string; store: Store }> {
  const start = folderOf(where === null || where === 'active' ? '.' : where)
  const worktree = await meta.worktreeOf(start)
  if (worktree === null) throw new Error(`${start} is not in a git worktree`)
  const main = await meta.mainCheckout(worktree)
  if (main === null) throw new Error(`no main checkout for ${worktree}`)
  return { worktree, store: new Store(main) }
}

export async function current(c: Context, a: { worktree: string | null }): Promise<void> {
  const { worktree, store } = await target(a.worktree)
  await print(c, worktree, meta.load(store).get(worktree))
}

interface Checkpoint {
  worktree: string | null
  comment: string | null
  workspaceStatus: string | null
  name: string | null
}

/** Publishes what the agent is at: a comment, the card's status, a name. */
export async function set(c: Context, a: Checkpoint): Promise<void> {
  if (a.comment === null && a.workspaceStatus === null && a.name === null) throw new Usage()
  const status = a.workspaceStatus === null ? null : meta.parseStatus(a.workspaceStatus)
  if (a.workspaceStatus !== null && status === null) throw new Error('empty status')
  const { worktree, store } = await target(a.worktree)
  const changed = meta.update(store, worktree, (m) => {
    if (a.comment !== null) Object.assign(m, { comment: a.comment.trim(), comment_at: meta.now() })
    if (status !== null) m.status = status
    if (a.name !== null) m.name = a.name.trim() || null
    return { ...m }
  })
  await print(c, worktree, changed)
}

async function print(c: Context, worktree: string, { comment, status, ...m }: meta.Meta): Promise<void> {
  const head = await git.currentBranch(worktree)
  const branch = head && head !== 'HEAD' ? head : null
  const name = meta.displayName({ comment, status, ...m }, branch, worktree)
  if (c.json) return c.say(JSON.stringify({ name, path: worktree, branch, comment, workspaceStatus: status ?? null }))
  c.say(`name: ${name}`)
  c.say(`path: ${worktree}`)
  if (branch) c.say(`branch: ${branch}`)
  c.say(`status: ${status ?? '-'}`)
  c.say(comment ? `comment:\n${comment}` : 'comment: -')
}
