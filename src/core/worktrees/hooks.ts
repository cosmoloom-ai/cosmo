import { fire } from '../plugins'
import { Store } from '../store'

/** Run the plugin hooks for a worktree that came or went. */
export function fireWorktree(root: string, event: 'worktree.created' | 'worktree.removed', folder: string, branch: string | null): void {
  void fire(new Store(root), root, event, { worktree_path: folder, branch: branch ?? '' })
}
