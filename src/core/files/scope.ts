import path from 'node:path'
import { comparable } from '../util/paths'
import { resolve } from './ops'
import { realPath } from './real_path'

/** A path that is not in the project: `..`, or a link that leads out of it. */
export class Outside extends Error {
  readonly kind = 'outside'

  constructor(rel: string) {
    super(`${rel} is outside of the project`)
    this.name = 'Outside'
  }
}

function check(root: string, file: string, rel: string): string {
  const [inner, outer] = [comparable(realPath(file)), comparable(realPath(root))]
  if (inner !== outer && !inner.startsWith(`${outer}/`)) throw new Outside(rel)
  return file
}

/** The absolute path of `rel`, whose content is to be read or written: it and every link on the way stay in the project. */
export const contentIn = (root: string, rel: string): string => check(root, resolve(root, rel), rel)

/** The absolute path of `rel` itself, to be moved or deleted: a link that leads out may go, but not what it leads to. */
export function entryIn(root: string, rel: string): string {
  const file = resolve(root, rel)
  if (comparable(file) === comparable(root)) throw new Outside(rel)
  check(root, path.dirname(file), rel)
  return file
}
