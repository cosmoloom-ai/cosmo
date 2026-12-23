import fs from 'node:fs'
import path from 'node:path'

/** `name` changed in the folder; null: anything may have. `isNew`: it may have been made, renamed or removed, not only written. */
type Heard = (name: string | null, isNew: boolean) => void

interface Watched {
  listeners: Set<Heard>
  watcher: fs.FSWatcher | null
  begins: NodeJS.Timeout | undefined
}

/** macOS begins to watch a moment after it was asked to: what changes in between nobody tells, so it is asked for once. */
const BEGIN_MS = process.platform === 'darwin' ? 500 : 0

/**
 * Watches single folders, not what is below them: those on screen, wherever they are. (The workspace's own watcher leaves out build
 * output and dependencies.) Who asks for the same folder shares one watcher.
 */
export class FolderWatch {
  private readonly folders = new Map<string, Watched>()

  /** Calls `heard` on every change in `dir`; returns how to stop. */
  on(dir: string, heard: Heard): () => void {
    const watched = this.folders.get(dir) ?? this.start(dir)
    watched.listeners.add(heard)
    return () => {
      watched.listeners.delete(heard)
      if (watched.listeners.size > 0 || this.folders.get(dir) !== watched) return
      watched.watcher?.close()
      clearTimeout(watched.begins)
      this.folders.delete(dir)
    }
  }

  private start(dir: string): Watched {
    const watched: Watched = { listeners: new Set(), watcher: null, begins: undefined }
    this.folders.set(dir, watched)
    this.connect(dir, watched)
    return watched
  }

  private connect(dir: string, watched: Watched): void {
    const tell = (name: string | null, isNew = true): void => {
      for (const heard of [...watched.listeners]) heard(name, isNew)
    }
    try {
      const watcher = fs.watch(dir, (event, name) => {
        tell(name === null ? null : path.basename(name), event === 'rename')
        // The folder was made anew: the old watcher sees nothing of it.
        if (name === null || name === path.basename(dir)) this.reconnect(dir, watched)
      })
      watcher.on('error', () => {
        watcher.close()
        watched.watcher = null
        tell(null)
      })
      watched.watcher = watcher
      clearTimeout(watched.begins)
      if (BEGIN_MS) watched.begins = setTimeout(() => tell(null), BEGIN_MS).unref()
    } catch {
      // Not there: whoever shows it learns that by reading it.
      watched.watcher = null
    }
  }

  private reconnect(dir: string, watched: Watched): void {
    if (this.folders.get(dir) !== watched) return
    watched.watcher?.close()
    this.connect(dir, watched)
  }
}
