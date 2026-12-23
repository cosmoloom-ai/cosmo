import path from 'node:path'
import * as home from '../home'

/** Cosmo's own settings folder: `COSMO_CONFIG_DIR` when set, else `cosmo` in the system's place for settings. */
export const configDir = (): string => process.env.COSMO_CONFIG_DIR || path.join(systemConfigDir(), 'cosmo')

function systemConfigDir(): string {
  const dir = home.dir()
  if (process.platform === 'win32') return home.appData() ?? path.join(dir, 'AppData', 'Roaming')
  if (process.platform === 'darwin') return path.join(dir, 'Library', 'Application Support')
  const xdg = home.isRedirected() ? undefined : process.env.XDG_CONFIG_HOME
  return xdg && path.isAbsolute(xdg) ? xdg : path.join(dir, '.config')
}
