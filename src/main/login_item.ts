import fs from 'node:fs'
import path from 'node:path'
import { app as electron } from 'electron'
import * as home from '../core/home'

/** Where Linux desktops look for what starts with them. */
const autostart = (): string => path.join(process.env.XDG_CONFIG_HOME || path.join(home.dir(), '.config'), 'autostart', 'cosmo.desktop')

/** Only an installed Cosmo: the one from the sources would start without its files. */
export const canStartAtLogin = (): boolean => electron.isPackaged && !process.env.COSMO_TEST

/** Whether Cosmo starts when the user signs in to this computer. The system knows it: the user may have changed it there. */
export function startsAtLogin(): boolean {
  if (!canStartAtLogin()) return false
  return process.platform === 'linux' ? fs.existsSync(autostart()) : electron.getLoginItemSettings().openAtLogin
}

export function setStartAtLogin(on: boolean): void {
  if (!canStartAtLogin()) return
  if (process.platform !== 'linux') return electron.setLoginItemSettings({ openAtLogin: on })
  const file = autostart()
  if (!on) return fs.rmSync(file, { force: true })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, desktopEntry(process.env.APPIMAGE || process.execPath))
}

/** An entry of the desktop that starts `program`: quoted for its command line, then with every backslash doubled, as the format wants it. */
export function desktopEntry(program: string): string {
  const quoted = program.replace(/[\\"`$]/g, '\\$&').replaceAll('%', '%%').replaceAll('\\', '\\\\')
  return `[Desktop Entry]\nType=Application\nName=Cosmo\nExec="${quoted}"\nX-GNOME-Autostart-enabled=true\n`
}
