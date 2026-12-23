import { list, listIgnored, QUICK_OPEN_LIMIT, rank, rankWithHistory } from '../../core/files'
import { logWarn } from '../../core/store/log'
import { Emitter } from '../../core/util/emitter'
import { reason } from '../../core/util/paths'
import type { Workspace } from '../../core/workspace'
import type { QuickOpenList } from '../../shared/files'

/** The names of a project are kept this long after they were last asked for. */
const KEEP_MS = 5 * 60_000
/** A listing that is older is made again when Quick Open comes up; what is known is shown meanwhile. */
const FRESH_MS = 2000

/** The file names of one workspace, for Quick Open: listed when first asked for, and again after something changed. */
class Names {
  files: string[] = []
  ignored: string[] = []
  reading = true
  private listed = -Infinity
  private isStale = true
  private running: AbortController | null = null
  private readonly stop: () => void
  timer: NodeJS.Timeout | undefined

  constructor(private readonly ws: Workspace, private readonly changed: () => void) {
    this.stop = ws.events.on('change', ({ domain }) => {
      if (domain === 'git') this.isStale = true
    })
  }

  refresh(): void {
    if (this.running || !this.isStale || performance.now() - this.listed < FRESH_MS) return
    this.isStale = false
    void this.list(this.running = new AbortController())
  }

  /** Everything git knows first: that is there soon, whatever a `node_modules` holds. */
  private async list({ signal }: AbortController): Promise<void> {
    const isFirst = this.listed === -Infinity
    const files: string[] = []
    const { root } = this.ws
    try {
      const found = await list(root, { signal, onFound: (entries) => {
        if (!isFirst) return
        for (const { path, dir } of entries) if (!dir) files.push(path)
        this.files = files.slice()
        this.changed()
      } })
      if (signal.aborted) return
      this.files = found.filter(({ dir }) => !dir).map(({ path }) => path)
      this.reading = false
      this.listed = performance.now()
      this.changed()
      const ignored = await listIgnored(root, { signal })
      if (signal.aborted) return
      this.ignored = ignored
      this.changed()
    } catch (e) {
      logWarn(`the files of ${root}: ${reason(e)}`)
      this.isStale = true
      this.reading = false
      this.changed()
    } finally {
      this.running = null
    }
  }

  close(): void {
    clearTimeout(this.timer)
    this.stop()
    this.running?.abort()
  }
}

/** The file names of the open workspaces. */
export class FileIndex extends Emitter<{ change: string }> {
  private readonly names = new Map<string, Names>()

  /** The best files for `query`; without one, the files opened lately and then the others by name. */
  find(ws: Workspace, query: string, recent: readonly string[]): QuickOpenList {
    const names = this.of(ws)
    const files = rankWithHistory(query, names.files, recent, QUICK_OPEN_LIMIT)
    const room = QUICK_OPEN_LIMIT - files.length
    return { files, ignored: query.trim() && room > 0 ? rank(query, names.ignored, room) : [], reading: names.reading }
  }

  private of(ws: Workspace): Names {
    let names = this.names.get(ws.root)
    if (!names) this.names.set(ws.root, (names = new Names(ws, () => this.emit('change', ws.root))))
    names.refresh()
    clearTimeout(names.timer)
    names.timer = setTimeout(() => this.drop(ws.root), KEEP_MS)
    names.timer.unref()
    return names
  }

  drop(root: string): void {
    this.names.get(root)?.close()
    this.names.delete(root)
  }
}
