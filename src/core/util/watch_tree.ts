import fs from 'node:fs'
import path from 'node:path'
import { logWarn } from '../store/log'
import { limiter } from './async'
import { reason } from './paths'

export interface TreeEvents {
  /** Something at `rel` (relative to the root, with `/`) was made, changed, renamed or removed. */
  changed(rel: string): void
  /** The system lost count: anything may have changed. */
  lost(): void
  /** Neither watched nor reported, with all below it. */
  skip(rel: string): boolean
}

/** Watch a folder and everything below it. Returns what ends it. */
export function watchTree(root: string, events: TreeEvents, system: NodeJS.Platform = process.platform): () => void {
  if (system === 'linux') {
    const watch = new FolderWatches(root, events)
    // What changed in a folder before its turn came was not seen.
    void watch.add('').then(() => watch.isOpen && events.lost())
    return () => watch.close()
  }
  // One subscription for the whole tree.
  const watcher = fs.watch(root, { recursive: true }, (_, name) => {
    if (name === null) return events.lost()
    const rel = name.replaceAll('\\', '/')
    if (!events.skip(rel)) events.changed(rel)
  })
  watcher.on('error', (e) => logWarn(`no longer watching ${root}: ${reason(e)}`))
  return () => watcher.close()
}

/** Linux watches folder by folder, up to a limit per user: each folder that is not skipped has a watch of its own. */
class FolderWatches {
  private watches = new Map<string, fs.FSWatcher>()
  private readonly walk = limiter(16)
  isOpen = true
  private failed = false

  constructor(
    private readonly root: string,
    private readonly events: TreeEvents
  ) {}

  close(): void {
    this.isOpen = false
    for (const watch of this.watches.values()) watch.close()
    this.watches.clear()
  }

  /** Watch the folder at `rel` and those below. `report`: it is new, so what is in it already is news too. */
  async add(rel: string, report = false): Promise<void> {
    if (!this.isOpen || this.failed || this.watches.has(rel) || (rel && this.events.skip(rel))) return
    try {
      const watch = fs.watch(path.join(this.root, rel), (_, name) => this.seen(rel, name))
      watch.on('error', () => this.remove(rel))
      this.watches.set(rel, watch)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return
      // Too many folders for this user: the ones watched so far stay.
      this.failed = code === 'ENOSPC' || code === 'EMFILE'
      logWarn(`not watching all of ${this.root}: ${reason(e)}`)
      return
    }
    const entries = await this.walk(() => fs.promises.readdir(path.join(this.root, rel), { withFileTypes: true })).catch(() => [])
    await Promise.all(
      entries.map((entry) => {
        const child = rel ? `${rel}/${entry.name}` : entry.name
        if (report && !this.events.skip(child)) this.events.changed(child)
        return entry.isDirectory() ? this.add(child, report) : undefined
      })
    )
  }

  private seen(dir: string, name: string | null): void {
    if (name === null) return this.events.lost()
    const rel = dir ? `${dir}/${name}` : name
    if (this.events.skip(rel)) return
    this.events.changed(rel)
    fs.lstat(path.join(this.root, rel), (e, stat) => {
      if (e) this.remove(rel)
      else if (stat.isDirectory()) void this.add(rel, true)
    })
  }

  /** The folder is gone (or has another name now). */
  private remove(rel: string): void {
    for (const [at, watch] of this.watches) {
      if (at !== rel && !at.startsWith(`${rel}/`)) continue
      watch.close()
      this.watches.delete(at)
    }
  }
}
