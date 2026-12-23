import type { Side } from './doc'
import { kindOf } from './kinds'

/** `view`: as what it is (a page, a table, a picture) · `source`: its text · `diff`: what is not committed. */
export type Mode = 'view' | 'source' | 'diff'

const modes = new Map<string, Mode>()
const idOf = (root: string, path: string): string => `${root}\n${path}`

/** The view a file was left in, on this side or else wherever it was. */
export function modeOf(root: string, path: string, side: Side): Mode {
  const id = idOf(root, path)
  return modes.get(`${side} ${id}`) ?? modes.get(id) ?? (kindOf(path) === 'text' ? 'source' : 'view')
}
export function setModeOf(root: string, path: string, side: Side, mode: Mode): void {
  const id = idOf(root, path)
  modes.set(id, mode)
  modes.set(`${side} ${id}`, mode)
}
/** A file that comes beside itself shows what the other side does not: its text beside the page made of it. */
export function showOtherMode(root: string, path: string, from: Side, to: Side): void {
  if (kindOf(path) !== 'text') modes.set(`${to} ${idOf(root, path)}`, modeOf(root, path, from) === 'source' ? 'view' : 'source')
}
