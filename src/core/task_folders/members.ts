import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { mapLimit } from '../util/async'
import { ancestors } from '../util/paths'
import { MANIFEST } from './manifest'

/** How many folders deep repositories are looked for, and how many are taken. */
const MAX_DEPTH = 3
const MAX_REPOS = 100

/** Build output, packages and the data of version control. */
const SKIPPED = new Set([
  ...['node_modules', '.next', 'dist', 'build', '.cache', 'vendor', '__pycache__', '.turbo', '.parcel-cache', 'target'],
  ...['.git', '.svn', '.hg', '.jj', '.sl', '.repo', 'CVS']
])

/** A repository of a project. */
export interface Member {
  /** Its path in the project, with `/` (`api`, `services/billing`). */
  id: string
  source: string
}

const exists = (file: string): Promise<boolean> => fsp.lstat(file).then(() => true, () => false)

/** The repositories in a project folder, the nearest first; what is in a repository belongs to it. Stops after `limit`. */
export async function scanMembers(project: string, limit = MAX_REPOS): Promise<Member[]> {
  const found: Member[] = []
  let level = await subfolders(project, '', 0)
  for (let depth = 1; level.length && depth <= MAX_DEPTH; depth++) {
    const kinds = await mapLimit(level, 16, async ({ source }) => {
      if (await exists(path.join(source, MANIFEST))) return 'task folder'
      return (await exists(path.join(source, '.git'))) ? 'repository' : 'folder'
    })
    for (const [i, folder] of level.entries()) if (kinds[i] === 'repository' && found.push(folder) >= limit) return found
    if (depth === MAX_DEPTH) break
    const plain = level.filter((_, i) => kinds[i] === 'folder')
    level = (await mapLimit(plain, 16, ({ id, source }) => subfolders(source, `${id}/`, depth))).flat()
  }
  return found
}

async function subfolders(dir: string, prefix: string, depth: number): Promise<Member[]> {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => e.isDirectory() && !SKIPPED.has(e.name) && (depth === 0 || !e.name.startsWith('.')))
    .map((e) => ({ id: prefix + e.name, source: path.join(dir, e.name) }))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}

/** Is `dir` in a Git checkout? */
export function inGitRepo(dir: string): boolean {
  for (const folder of ancestors(path.resolve(dir))) if (fs.existsSync(path.join(folder, '.git'))) return true
  return false
}

const KEEP_MS = 10_000
const answers = new Map<string, { at: number; answer: Promise<boolean> }>()

/** Is `root` a project of several repositories: a plain folder with repositories in it? The sidebar asks often, so an answer is kept a moment. */
export function isMultiRepo(root: string): Promise<boolean> {
  const known = answers.get(root)
  if (known && performance.now() - known.at < KEEP_MS) return known.answer
  if (answers.size > 100) answers.clear()
  // One repository settles it.
  const plain = !inGitRepo(root) && !fs.existsSync(path.join(root, MANIFEST))
  const answer = plain ? scanMembers(root, 1).then((found) => found.length > 0) : Promise.resolve(false)
  answers.set(root, { at: performance.now(), answer })
  return answer
}
