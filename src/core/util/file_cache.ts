import fs from 'node:fs'

interface Entry<T> {
  mtime: number
  size: number
  value: T
}

/**
 * What `read` makes of a file, kept while the file's time and size stay the same. The value is shared: do not change it.
 * `read` gets the path only when the file exists; a missing file gives `missing`.
 */
export class FileCache<T> {
  private entries = new Map<string, Entry<T>>()

  constructor(
    private read: (file: string) => T,
    private missing: T,
    private max = 512
  ) {}

  get(file: string): T {
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat) {
      this.entries.delete(file)
      return this.missing
    }
    const known = this.entries.get(file)
    if (known && known.mtime === stat.mtimeMs && known.size === stat.size) return known.value
    const value = this.read(file)
    if (this.entries.size >= this.max) this.entries.clear()
    // Written within the clock's grain it may change again without a new time: not kept.
    if (Date.now() - stat.mtimeMs > 20) this.entries.set(file, { mtime: stat.mtimeMs, size: stat.size, value })
    return value
  }

  forget(file?: string): void {
    if (file === undefined) this.entries.clear()
    else this.entries.delete(file)
  }
}
