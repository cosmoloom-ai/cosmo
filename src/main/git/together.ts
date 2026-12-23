import { userAsked } from '../../core/git'
import { commitFiles } from '../../core/review/commit'
import { pushMember } from '../../core/task_folders'
import { mapLimit } from '../../core/util/async'
import { type CardPr, cardPrs } from '../../core/worktree_create'
import type { Checkout, Together } from '../../shared/review'
import { why } from '../text'
import type { Git } from './index'
import { changedRepositories, repositoriesIn } from './repositories'

/** The same thing in several repositories of a folder, one after the other; one that refuses does not hold up the others. */
async function inEach(git: Git, { root, cwd }: Checkout, picked: readonly string[], work: (path: string) => Promise<void>): Promise<Together> {
  const all = await repositoriesIn(git.workspaces.get(root).root, cwd)
  const done: string[] = []
  const failed: Together['failed'] = []
  for (const { id, path } of all.filter((one) => picked.includes(one.path))) {
    await work(path).then(() => done.push(id), (e: unknown) => failed.push({ id, why: why(e) }))
    git.checkouts.changed(path)
  }
  git.checkouts.changed(cwd)
  return { done, failed, undo: null }
}

/** Commits in each what is staged there, else all of its changes. Taking it back takes back every one of them. */
export async function commitTogether(git: Git, at: Checkout, picked: readonly string[], message: string): Promise<Together> {
  const back: { path: string; undo: () => Promise<void> }[] = []
  const made = await inEach(git, at, picked, async (path) => {
    const { undo } = await commitFiles(path, message, null)
    if (undo) back.push({ path, undo })
  })
  if (back.length < made.done.length || back.length === 0) return made
  return { ...made, undo: git.undo.add(async () => {
    for (const { path, undo } of back) await undo().finally(() => git.checkouts.changed(path))
    git.checkouts.changed(at.cwd)
  }) }
}

/** The open pull request of each repository's branch, by the repository's folder. */
export async function pullsTogether(git: Git, { root, cwd }: Checkout): Promise<Record<string, CardPr>> {
  const all = await changedRepositories(git.workspaces.get(root).root, cwd)
  const found = await mapLimit(all, 4, async ({ path, branch }): Promise<[string, CardPr | undefined]> => [path, branch === null ? undefined : (await cardPrs(path)).get(branch)])
  return Object.fromEntries(found.filter((one): one is [string, CardPr] => one[1] !== undefined))
}

/** Pushes the branch of each; one that is not on the remote yet is put there. */
export const pushTogether = (git: Git, at: Checkout, picked: readonly string[]): Promise<Together> => inEach(git, at, picked, (path) => userAsked(() => pushMember({ checkout_path: path })))
