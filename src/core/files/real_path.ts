import fs from 'node:fs'
import path from 'node:path'
import { ancestors } from '../util/paths'

/** Where `file` really is, its links followed; what does not exist yet is counted from the nearest folder that does. */
export function realPath(file: string): string {
  const whole = path.resolve(file)
  for (const up of ancestors(whole)) {
    try {
      return path.join(fs.realpathSync.native(up), path.relative(up, whole))
    } catch {
      // A link that points nowhere names a place all the same.
      const target = linkTarget(up)
      if (target !== null) return realPath(path.join(target, path.relative(up, whole)))
    }
  }
  return whole
}

function linkTarget(file: string): string | null {
  try {
    return path.resolve(path.dirname(file), fs.readlinkSync(file))
  } catch {
    return null
  }
}
