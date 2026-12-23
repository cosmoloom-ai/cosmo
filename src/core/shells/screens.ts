import fs from 'node:fs/promises'
import path from 'node:path'
import { logWarn, type Store } from '../store'
import { reason } from '../util/paths'
import type { Shell } from './shell'

/** The screens of a workspace's terminals, kept for the next start when the user wants that. */

/** A larger one is not kept. */
export const MAX_BYTES = 8 * 1024 * 1024

let on = false

/** Settings › General "Restore terminal screen history". */
export function setHistory(wanted: boolean): void {
  on = wanted
}

const folder = (store: Store): string => path.join(store.runsDir(), 'terminal-history')
const file = (store: Store, id: string): string => path.join(folder(store), `${path.basename(id)}.vt`)

/** What terminal `id` showed last. */
export const load = async (store: Store, id: string): Promise<Buffer | null> => (on ? fs.readFile(file(store, id)).catch(() => null) : null)

export const forget = (store: Store, id: string): void => void fs.rm(file(store, id), { force: true }).catch(() => {})

/** The user wants none kept: they go. */
export const clear = (store: Store): Promise<void> => (on ? Promise.resolve() : fs.rm(folder(store), { recursive: true, force: true }))

/** Keep what `shell` shows now. */
export async function keep(store: Store, { id, session, temp }: Shell): Promise<void> {
  if (!on || temp || !session) return
  const screen = session.snapshot()
  if (screen.length > MAX_BYTES) return forget(store, id)
  const fresh = `${file(store, id)}.${process.pid}.tmp~`
  try {
    await fs.mkdir(folder(store), { recursive: true })
    await fs.writeFile(fresh, screen)
    await fs.rename(fresh, file(store, id))
  } catch (e) {
    logWarn(`the screen of terminal ${id} was not kept: ${reason(e)}`)
  }
}
