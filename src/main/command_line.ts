import fs from 'node:fs'
import path from 'node:path'
import * as home from '../core/home'

export interface Named {
  /** The folder to open; null when none was named. */
  folder: string | null
  /** What was named and is no folder. */
  wrong: string | null
}

/** The folder a command line names (`cosmo ../shop`, `cosmo ~/shop`), seen from `cwd`. `skip`: the names before it, which start Cosmo itself. */
export function folderIn(args: readonly string[], cwd: string, skip: number): Named {
  const [name] = args.filter((arg) => !arg.startsWith('-')).slice(skip)
  if (name === undefined) return { folder: null, wrong: null }
  // A shell leaves the `~` of a quoted name, and of one that a script passes on.
  const folder = path.resolve(cwd, name.replace(/^~(?=$|[/\\])/, () => home.dir()))
  return fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ? { folder, wrong: null } : { folder: null, wrong: name }
}
