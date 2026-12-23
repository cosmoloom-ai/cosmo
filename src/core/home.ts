import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The user's home folder, the one place every read and write under it starts from. `COSMO_HOME_DIR` moves it, so that
 * tests and manual checks never touch the user's files; the installed app ignores the variable, and unit tests get a
 * folder of their own when it is not set.
 */
export const VAR = 'COSMO_HOME_DIR'

const installed = fileURLToPath(import.meta.url).includes('app.asar')

function redirected(): string | null {
  if (installed) return null
  if (process.env[VAR]) return process.env[VAR]
  return process.env.VITEST ? path.join(os.tmpdir(), `cosmo-test-home-${process.pid}`) : null
}

export function isRedirected(): boolean {
  return redirected() !== null
}

export const dir = (): string => redirected() ?? real()

/** The user's own home folder, also while it is moved: to know it, never to write there. */
export const real = (): string => os.homedir()

/** Per-user application data that roams (`%APPDATA%`); null where there is none. */
export function appData(): string | null {
  const home = redirected()
  return home ? path.join(home, 'AppData', 'Roaming') : process.env.APPDATA || null
}

/** Per-user application data of this machine (`%LOCALAPPDATA%`); null where there is none. */
export function localAppData(): string | null {
  const home = redirected()
  return home ? path.join(home, 'AppData', 'Local') : process.env.LOCALAPPDATA || null
}

/** A path as people write it: `~/code/shop` for what is in the home folder. Windows has no such way. */
export function short(place: string): string {
  const inside = path.relative(dir(), place)
  if (process.platform === 'win32' || inside.startsWith('..') || path.isAbsolute(inside)) return place
  return inside ? `~/${inside}` : '~'
}
