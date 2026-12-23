import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { type DiffLine, parseDiff, userAsked } from '../git'
import { capture } from '../process'

/** What differs between the file on disk and the editor's text (the changed-on-disk banner's Compare). */
export async function compare(disk: string, mine: string): Promise<DiffLine[]> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cosmo-compare-'))
  try {
    await Promise.all([fsp.writeFile(path.join(dir, 'disk'), disk), fsp.writeFile(path.join(dir, 'editor'), mine)])
    // A folder of Cosmo's own: git reads no workspace here.
    const args = ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U3', '--', 'disk', 'editor']
    const { stdout } = await userAsked(() => capture('git', args, { cwd: dir, limit: 30_000 }))
    return parseDiff(stdout).filter((l) => l.kind !== 'meta')
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}
