import fs from 'node:fs'
import path from 'node:path'
import * as home from '../core/home'

/** A path as the command line gives it: relative to here, or from `~`, which shells leave alone in `--cwd=~/shop`. */
export const pathOf = (text: string): string => path.resolve(/^~(?=$|[/\\])/.test(text) ? home.dir() + text.slice(1) : text)

/** The same for a folder that has to be there. */
export function folderOf(text: string): string {
  const folder = pathOf(text)
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${folder} is not a folder`)
  return folder
}
