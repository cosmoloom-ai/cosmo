import fs from 'node:fs'
import path from 'node:path'
import { repository } from '../git'

/**
 * The folder of the project `root` in the worktree `folder` lies in: agents, setup scripts and checks work there. It is the worktree
 * itself, unless the project is a folder inside its repository.
 */
export function projectIn(root: string, folder: string): string {
  const top = repository(root)?.top
  const inner = top && path.relative(top, path.resolve(root))
  if (!inner) return folder
  const there = path.join(repository(folder)?.top ?? folder, inner)
  return fs.existsSync(there) ? there : folder
}
