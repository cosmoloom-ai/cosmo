// Makes a fresh working copy of a task: one commit, installed and ready.
// node prepare.mjs <task>
import { randomBytes } from 'node:crypto'
import { join, relative } from 'node:path'
import { bench, copies, git, isMain, options, task, work } from './lib/common.mjs'
import { copyStart, install } from './lib/copy.mjs'

const inside = (path, folder) => !relative(folder, path).startsWith('..')

// Returns the folder of the run and in it the project. The name of the folder says nothing about the run.
export function prepare(t) {
  if (inside(copies, bench) || inside(copies, work)) throw new Error(`BENCH_COPIES (${copies}) must lie outside ${bench} and ${work}`)
  const root = join(copies, randomBytes(4).toString('hex'))
  const dir = join(root, t.project)
  const start = copyStart(t, dir)
  const installed = install(t, dir)
  const changed = git(dir, ['status', '--porcelain'])
  if (changed) throw new Error(`The install changed files of ${t.id}:\n${changed}`)
  return { root, dir, start, installed }
}

if (isMain(import.meta)) {
  const [id] = options()._
  const { dir, start, installed } = prepare(task(id))
  console.log(`${dir}\ncommit ${start}, installed in ${installed} s`)
}
