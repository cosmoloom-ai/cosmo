import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Store } from '../../core/store'
import { mapLimit } from '../../core/util/async'
import { fields, str } from '../../core/util/fields'
import { WorktreeLists } from '../../core/worktree_lists'

/** A file the user looked at, and what it held then. */
interface Mark {
  path: string
  content: string
}
const from = (raw: unknown): Mark => ({ path: str(fields(raw).path), content: str(fields(raw).content) })

const LARGEST = 4 << 20

/** Which files of a checkout the user has looked at; one that changes since has to be looked at again. */
export class Viewed {
  private readonly lists = new WorktreeLists<Mark>('worktrees/viewed.json', from)
  /** The contents last seen, by file, with its time and size: only a file that changed is read again. */
  private readonly contents = new Map<string, { stamp: string; content: string }>()

  /** The marked files that are as they were. */
  async of(store: Store, top: string): Promise<Set<string>> {
    const marks = this.lists.of(store, top)
    const now = await mapLimit(marks, 8, (mark) => this.contentOf(path.join(top, mark.path)))
    return new Set(marks.filter((mark, i) => mark.content === now[i]).map((mark) => mark.path))
  }

  async set(store: Store, top: string, file: string, viewed: boolean): Promise<void> {
    const content = viewed ? await this.contentOf(path.join(top, file)) : ''
    this.lists.update(store, top, (marks) => {
      const others = marks.filter((mark) => mark.path !== file)
      marks.splice(0, marks.length, ...others, ...(viewed ? [{ path: file, content }] : []))
    })
  }

  private async contentOf(file: string): Promise<string> {
    const stat = await fsp.lstat(file).catch(() => null)
    if (!stat) return 'gone'
    const stamp = `${stat.mtimeMs} ${stat.size}`
    if (!stat.isFile() || stat.size > LARGEST) return stamp
    const known = this.contents.get(file)
    if (known?.stamp === stamp) return known.content
    const content = createHash('sha1').update(await fsp.readFile(file)).digest('base64url')
    if (this.contents.size > 5000) this.contents.clear()
    this.contents.set(file, { stamp, content })
    return content
  }
}
