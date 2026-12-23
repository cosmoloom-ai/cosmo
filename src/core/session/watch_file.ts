import fs from 'node:fs'
import fsp from 'node:fs/promises'

/** Events tell of a change at once; a look now and then covers what they miss: a file replaced, a network drive. */
const LOOK_MS = 1500
/** A file that is not there yet has no events. */
const MISSING_LOOK_MS = 250

/** Calls `changed` whenever `file` appears, grows or is replaced (now and then once too often). Returns how to stop. */
export function watchFile(file: string, changed: () => void): () => void {
  let events: fs.FSWatcher | null = null
  let inode: number | null = null
  let seen = ''
  let stopped = false
  let timer: NodeJS.Timeout | undefined

  // Events follow the file itself, not its name: a new file under the name needs a new watch.
  const listen = (): void => {
    events?.close()
    events = null
    try {
      events = fs.watch(file, { persistent: false }, changed).on('error', () => {})
    } catch {
      // Gone again, or a place without events: the looks go on.
    }
  }
  const look = async (): Promise<void> => {
    const stat = await fsp.stat(file).catch(() => null)
    if (stopped) return
    if (stat && stat.ino !== inode) listen()
    inode = stat?.ino ?? null
    const now = stat ? `${stat.ino} ${stat.size} ${stat.mtimeMs}` : ''
    if (now !== seen) changed()
    seen = now
    timer = setTimeout(look, stat ? LOOK_MS : MISSING_LOOK_MS).unref()
  }
  void look()
  return () => {
    stopped = true
    clearTimeout(timer)
    events?.close()
  }
}
