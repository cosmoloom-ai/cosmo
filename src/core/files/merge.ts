import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { userAsked } from '../git'
import { capture } from '../process'

export interface Merged {
  text: string
  /** Places both sides changed: they are in the text with conflict markers. */
  conflicts: number
}

/**
 * Two changes of one text brought together: `mine` in the editor and `disk`, both made from `base`. What only one of them changed is
 * taken from it. The markers name the sides with `labels`.
 */
export async function merge(base: string, mine: string, disk: string, labels: { mine: string; disk: string }): Promise<Merged> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cosmo-merge-'))
  try {
    // A last line without its end would be glued to the marker after it.
    const all = [mine, base, disk]
    const isOpen = all.some((text) => text !== '' && !text.endsWith('\n'))
    const whole = (text: string): string => (text === '' || text.endsWith('\n') ? text : `${text}\n`)
    await Promise.all(['mine', 'base', 'disk'].map((name, i) => fsp.writeFile(path.join(dir, name), whole(all[i]!))))
    const args = ['merge-file', '-p', '-L', labels.mine, '-L', 'base', '-L', labels.disk, 'mine', 'base', 'disk']
    // A folder of Cosmo's own: git reads no workspace here.
    const { code, stdout, stderr } = await userAsked(() => capture('git', args, { cwd: dir, limit: 30_000 }))
    if (code === null || code > 127) throw new Error(stderr.trim() || 'git merge-file')
    // Open at the end as the side is that changed it.
    const ends = disk.endsWith('\n') === base.endsWith('\n') ? mine : disk
    const text = isOpen && code === 0 && !ends.endsWith('\n') ? stdout.replace(/\n$/, '') : stdout
    return { text, conflicts: code }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}
