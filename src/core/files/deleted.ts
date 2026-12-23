import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { t, tf } from '../i18n'
import { logWarn } from '../store/log'
import { reason } from '../util/paths'
import { trash } from './trash'

/** Larger things go to the trash without a copy: undoing them is done from there. */
const MOST_ENTRIES = 5000
const MOST_BYTES = 200 << 20

/** Something that went to the trash. */
export interface Deleted {
  /** Puts it back where it was; null when it is only in the trash. */
  restore: (() => Promise<void>) | null
  /** The user will not undo it any more. */
  forget(): Promise<void>
}

/**
 * Moves `file` to the system's trash. No system says where in the trash a thing lands, so a copy for Undo is kept in the folder
 * `copies` (a clone where the disk can, which takes no space).
 */
export async function deleteToTrash(file: string, copies: string, take: (file: string) => Promise<void> = trash): Promise<Deleted> {
  const folder = path.join(copies, randomUUID())
  const copy = path.join(folder, path.basename(file))
  const forget = (): Promise<void> => fsp.rm(folder, { recursive: true, force: true })
  let isKept = false
  try {
    if (await isSmall(file)) {
      await fsp.mkdir(folder, { recursive: true })
      await fsp.cp(file, copy, { recursive: true, dereference: false, verbatimSymlinks: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE })
      isKept = true
    }
  } catch (e) {
    logWarn(`no copy of ${file} for undo: ${reason(e)}`)
    await forget()
  }
  try {
    await take(file)
  } catch (e) {
    await forget()
    throw e
  }
  if (!isKept) return { restore: null, forget }
  return {
    async restore() {
      if (!fs.existsSync(copy)) throw new Error(t('files.no_longer_kept'))
      if (fs.lstatSync(file, { throwIfNoEntry: false })) throw new Error(tf('files.exists', { name: path.basename(file) }))
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await fsp.rename(copy, file)
      await forget()
    },
    forget
  }
}

async function isSmall(file: string): Promise<boolean> {
  let entries = 0
  let bytes = 0
  const waiting = [file]
  for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
    const stat = await fsp.lstat(at)
    entries++
    bytes += stat.isFile() ? stat.size : 0
    if (entries > MOST_ENTRIES || bytes > MOST_BYTES) return false
    if (stat.isDirectory()) for (const name of await fsp.readdir(at)) waiting.push(path.join(at, name))
  }
  return true
}
