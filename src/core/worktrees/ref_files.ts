import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FileCache } from '../util/file_cache'

/** Can be large (a line per branch and tag), and changes rarely. */
const packed = new FileCache((file) => fs.readFileSync(file, 'latin1'), '', 32)

const HASH = /^[0-9a-f]{40,64}$/

/** The text of a small file of git's; empty when there is none. */
export const readText = (file: string): Promise<string> => fsp.readFile(file, 'utf8').then((text) => text.trim(), () => '')

/** The commit of a ref (`refs/heads/x`), from the files of a repository's shared git folder; null when there is none. */
export async function commitOf(commonDir: string, ref: string): Promise<string | null> {
  const loose = await readText(path.join(commonDir, ref))
  if (HASH.test(loose)) return loose
  const refs = packed.get(path.join(commonDir, 'packed-refs'))
  // Names are bytes here, as the whole file is read as latin1.
  const at = refs.indexOf(` ${Buffer.from(ref).toString('latin1')}\n`)
  const hash = at < 0 ? '' : refs.slice(refs.lastIndexOf('\n', at) + 1, at)
  return HASH.test(hash) ? hash : null
}

/** Whether the repository keeps its refs in another format than these files. */
export const usesReftable = (commonDir: string): boolean => fs.existsSync(path.join(commonDir, 'reftable'))
