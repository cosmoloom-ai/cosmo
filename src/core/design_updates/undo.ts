import fs from 'node:fs'
import { replaceFile, type Store } from '../store'
import { fields, str } from '../util/fields'

/**
 * What a contract or a screen was before Cosmo brought it up to date, until the user has seen the change. (A diagram has the same for every change
 * of an agent, `diagrams/before.ts`.)
 */
const DIR = 'worktrees/documents-before'
const fileOf = (store: Store, rel: string): string => store.path(`${DIR}/${encodeURIComponent(rel)}`)

interface Kept {
  before: string
  after: string
}

function read(store: Store, rel: string): Kept | null {
  try {
    const kept = fields(JSON.parse(fs.readFileSync(fileOf(store, rel), 'utf8')))
    return { before: str(kept.before), after: str(kept.after) }
  } catch {
    return null
  }
}

/** After several changes nobody has seen, all of them are taken back. */
export function keepUndo(store: Store, rel: string, before: string, after: string): void {
  const kept = read(store, rel)
  replaceFile(fileOf(store, rel), JSON.stringify({ before: kept?.after === before ? kept.before : before, after } satisfies Kept))
}

/** What it was; null: nothing was changed, or somebody went on with it since, and that must not get lost. */
export function undoOf(store: Store, rel: string, now: string): string | null {
  const kept = read(store, rel)
  return kept?.after === now ? kept.before : null
}

export const forgetUndo = (store: Store, rel: string): void => fs.rmSync(fileOf(store, rel), { force: true })

/** The files that have something to take back, if they still are what was written. */
export function undoable(store: Store): string[] {
  try {
    return fs.readdirSync(store.path(DIR)).map(decodeURIComponent)
  } catch {
    return []
  }
}
