import { contentIn, entryIn, Outside } from '../../core/files'
import { repositoryPlaces } from '../../core/git'
import { canonical, inside, samePath } from '../../core/util/paths'
import type { OpenWorkspace, Workspaces } from '../workspaces'

/** The workspace a folder belongs to: itself, a folder in it, or a worktree of its repository wherever that is. */
export function workspaceOf(workspaces: Workspaces, root: string): OpenWorkspace {
  const open = workspaces.all()
  const own = workspaces.find(root) ?? open.find((ws) => inside(root, ws.root))
  if (own) return own
  // The link from a worktree to its repository was checked both ways.
  const places = repositoryPlaces(root)
  const isWorktree = places.length > 1 && samePath(canonical(places[0]!), canonical(root))
  const main = isWorktree ? open.find((ws) => places.some((place) => samePath(canonical(place), canonical(ws.root)))) : undefined
  if (!main) throw new Outside(root)
  return main
}

/** The files a window may read and change: those of the open workspaces, links that lead out of them not followed. */
export class Roots {
  constructor(private readonly workspaces: Workspaces) {}

  workspace(root: string): OpenWorkspace {
    return workspaceOf(this.workspaces, root)
  }

  /** The absolute path of a file whose content is read or written. */
  content(root: string, path: string): string {
    this.workspace(root)
    return contentIn(root, path)
  }

  /** The absolute path of an entry that is moved or deleted. */
  entry(root: string, path: string): string {
    this.workspace(root)
    return entryIn(root, path)
  }
}
