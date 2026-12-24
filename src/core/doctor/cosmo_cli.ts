import fs from 'node:fs'
import path from 'node:path'
import { configDir } from '../config/dir'
import { which } from '../process'

/** Where the `cosmo` command is: the one shipped with this program, else the one on PATH, else the one the app wrote for its terminals. */
export function cosmoCli(): string | null {
  const shipped = (process as { resourcesPath?: string }).resourcesPath
  const folders = [process.env.COSMO_CLI_DIR, path.dirname(process.execPath), shipped && path.join(shipped, 'bin')]
  const names = process.platform === 'win32' ? ['cosmo.exe', 'cosmo.cmd'] : ['cosmo']
  const inside = (folder: string | undefined): string | null => {
    const found = folder && names.find((name) => name !== path.basename(process.execPath) && namesIn(folder).includes(name))
    return found ? path.join(folder, found) : null
  }
  for (const folder of folders) {
    const found = inside(folder)
    if (found) return found
  }
  return which('cosmo') ?? inside(path.join(configDir(), 'bin'))
}

/** Listed, not looked up: on a disk that ignores case the app itself, `Cosmo`, would answer to `cosmo`. */
function namesIn(folder: string): string[] {
  try {
    return fs.readdirSync(folder)
  } catch {
    return []
  }
}
