import fs from 'node:fs'
import path from 'node:path'
import { which } from '../process'

/** Where the `cosmo` command is: the one shipped with this program, else the one on PATH. */
export function cosmoCli(): string | null {
  const shipped = (process as { resourcesPath?: string }).resourcesPath
  const folders = [process.env.COSMO_CLI_DIR, path.dirname(process.execPath), shipped && path.join(shipped, 'bin')]
  const names = process.platform === 'win32' ? ['cosmo.exe', 'cosmo.cmd'] : ['cosmo']
  for (const folder of folders) {
    const found = folder && names.find((name) => name !== path.basename(process.execPath) && namesIn(folder).includes(name))
    if (found) return path.join(folder, found)
  }
  return which('cosmo')
}

/** Listed, not looked up: on a disk that ignores case the app itself, `Cosmo`, would answer to `cosmo`. */
function namesIn(folder: string): string[] {
  try {
    return fs.readdirSync(folder)
  } catch {
    return []
  }
}
