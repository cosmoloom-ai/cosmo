import { checkoutState, isCosmoState, samePath } from '../../core/git'
import { repository } from '../../core/git/places'
import * as taskFolders from '../../core/task_folders'
import { scanMembers } from '../../core/task_folders/members'
import { mapLimit } from '../../core/util/async'
import type { InnerRepository } from '../../shared/review'

/** So many are asked at once. */
const AT_ONCE = 8

/** The repositories in a folder that is none itself: a task folder of the project `top`, or the project when it has several. */
export async function repositoriesIn(top: string, folder: string): Promise<{ id: string; path: string }[]> {
  if (repository(folder)) return []
  const task = taskFolders.read(folder)
  if (task && samePath(task.project_root, top)) return taskFolders.TaskFolder.gitMembers(task).map(({ member_id, checkout_path }) => ({ id: member_id, path: checkout_path }))
  return samePath(folder, top) && (await taskFolders.isMultiRepo(top)) ? (await scanMembers(top)).map(({ id, source }) => ({ id, path: source })) : []
}

/** The same with how each stands; without numbers where git cannot tell. */
export const changedRepositories = async (top: string, folder: string): Promise<InnerRepository[]> =>
  mapLimit(await repositoriesIn(top, folder), AT_ONCE, async (inner) => {
    const state = await checkoutState(inner.path, { untracked: 'normal' }).catch(() => null)
    return { ...inner, files: state && state.changes.filter(({ path }) => !isCosmoState(path)).length, branch: state?.branch ?? null, ahead: state?.ahead ?? null }
  })
