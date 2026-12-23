import path from 'node:path'
import { canonical, comparable } from '../util/paths'

/** The real path when it exists, else absolute with `.` and `..` resolved by name. */
export const realPath = (p: string): string => canonical(path.resolve(p))

/** The file system's root, a drive, or a whole network share. */
function isRoot(form: string): boolean {
  if (form.startsWith('//')) return form.split('/').filter(Boolean).length <= 2
  return form === '' || /^[a-z]:$/i.test(form)
}

/** A root, a home, or a folder containing a home: never trusted in advance where trust covers subfolders. */
export function tooBroad(folder: string, homes: string[]): boolean {
  const homeForms = homes.flatMap((home) => [comparable(home), comparable(realPath(home))])
  return [path.resolve(folder), realPath(folder)].map(comparable).some((form) => isRoot(form) || homeForms.some((home) => `${home}/`.startsWith(`${form}/`)))
}
