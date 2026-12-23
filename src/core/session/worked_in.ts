import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { repository } from '../git/places'
import * as home from '../home'
import { now } from '../model'
import { mapLimit } from '../util/async'
import { canonical, comparable, inside } from '../util/paths'
import { type Roots, sessionFiles } from './session_files'
import { summaryOf } from './session_list'

const DAYS = 180
/** Conversations looked into at most: many are of the same few projects. */
const LOOKED_INTO = 240
const AT_ONCE = 16

/** The projects the user's agents worked in, also without Cosmo, the last one first: at most `limit`, only those that are still there. */
export async function workedIn(roots: Roots, limit: number): Promise<string[]> {
  const files = (await sessionFiles(roots, now() - DAYS * 86_400)).slice(0, LOOKED_INTO)
  // A home that is itself in a temporary folder is one of a test.
  const temporary = [os.tmpdir(), '/tmp'].filter((dir) => !inside(home.dir(), dir))
  const isProject = (folder: string): boolean => !inside(home.dir(), folder) && !temporary.some((dir) => inside(folder, dir))
  const found = new Map<string, string>()
  for (let at = 0; at < files.length && found.size < limit; at += AT_ONCE) {
    for (const summary of await mapLimit(files.slice(at, at + AT_ONCE), AT_ONCE, summaryOf)) {
      if (!summary?.cwd || !isFolder(summary.cwd)) continue
      const folder = [projectOf(summary.cwd), canonical(summary.cwd)].find(isProject)
      if (folder !== undefined && !found.has(comparable(folder))) found.set(comparable(folder), folder)
    }
  }
  return [...found.values()].slice(0, limit)
}

/** The checkout `folder` is in; of a worktree the project it belongs to. */
function projectOf(folder: string): string {
  const repo = repository(canonical(folder))
  if (!repo) return canonical(folder)
  // A submodule's git data lies inside that of the repository around it: it is a project of its own.
  const main = path.basename(repo.common_dir) === '.git' ? path.dirname(repo.common_dir) : repo.top
  return canonical(isFolder(main) ? main : repo.top)
}

const isFolder = (folder: string): boolean => path.isAbsolute(folder) && (fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false)
