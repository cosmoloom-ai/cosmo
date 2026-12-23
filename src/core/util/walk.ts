import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

/** A file under a folder: its path from there with `/`, and what it is. */
export interface Walked {
  path: string
  entry: Dirent
}

/**
 * Everything under `dir` that is no folder, by path. Links are listed and never followed (Node's own recursive `readdir` does follow them,
 * out of the folder and round in circles). Names for which `skip` answers true are left out, folders with all that is in them.
 */
export async function walk(dir: string, skip: (name: string) => boolean = () => false): Promise<Walked[]> {
  const found: Walked[] = []
  const enter = async (inside: string): Promise<void> => {
    for (const entry of await fs.readdir(path.join(dir, inside), { withFileTypes: true })) {
      if (skip(entry.name)) continue
      const file = inside + entry.name
      if (entry.isDirectory()) await enter(`${file}/`)
      else found.push({ path: file, entry })
    }
  }
  await enter('')
  return found.sort((a, b) => (a.path < b.path ? -1 : 1))
}
