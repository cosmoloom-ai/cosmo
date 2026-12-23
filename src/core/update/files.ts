import nodeFs from 'node:fs'
import path from 'node:path'
import { configDir } from '../config/dir'
import { sleep } from '../util/async'

/** The file functions without Electron's view of `app.asar`, which `node:fs` takes for a folder there. */
export const fs = (process.getBuiltinModule('original-fs') as typeof nodeFs | undefined) ?? nodeFs

/** Not `updates`: the earlier app keeps an update of its own there, and empties it. */
export const updatesDir = (): string => path.join(configDir(), 'app-updates')
export const updateFile = (name: string): string => path.join(updatesDir(), name)

export const remove = (target: string): Promise<void> => fs.promises.rm(target, { recursive: true, force: true, maxRetries: 3 })

/** A file with something in it. */
export function isFile(file: string): boolean {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  return !!stat?.isFile() && stat.size > 0
}

/** Rename, tried again for `patience` ms: on Windows a virus scanner, or a command that is about to end, may hold it. */
export async function move(from: string, to: string, patience = 0): Promise<void> {
  const until = performance.now() + patience
  for (;;) {
    try {
      return await fs.promises.rename(from, to)
    } catch (e) {
      if (performance.now() >= until || (e as NodeJS.ErrnoException).code === 'ENOENT') throw e
      await sleep(200)
    }
  }
}
