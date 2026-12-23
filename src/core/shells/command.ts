import os from 'node:os'
import path from 'node:path'
import { capture, which } from '../process'
import * as termSettings from '../term_settings'
import type { ShellChoice, TerminalSettings } from '../term_settings'
import { userShell } from './login_path'

/** A program and its arguments. */
export type Command = [program: string, args: string[]]

const WINDOWS = process.platform === 'win32'

/** The shells that take `-l`. */
const LOGIN_SHELLS = new Set(['sh', 'bash', 'zsh', 'ksh', 'dash', 'fish', 'csh', 'tcsh', 'pwsh'])

/** The shell a new terminal runs, as the settings say. */
export const defaultShell = (): Command => shellCommand(termSettings.get())

/** The shell for `choice`; one that this computer does not have is the system's. */
export function shellCommand(settings: Readonly<TerminalSettings>, choice: ShellChoice = settings.shell): Command {
  const custom = settings.custom_shell.trim()
  if (choice === 'custom' && custom) return [custom, settings.shell_args.map((arg) => arg.trim()).filter(Boolean)]
  if (WINDOWS) {
    if (choice === 'cmd') return ['cmd.exe', []]
    if (choice === 'wsl') return ['wsl.exe', []]
    // PowerShell 7, else the one that comes with Windows.
    return [which('pwsh.exe') ?? 'powershell.exe', ['-NoLogo']]
  }
  const program = choice === 'power_shell' && which('pwsh') ? 'pwsh' : userShell()
  // A desktop app on macOS has not been through a login; terminals there start login shells.
  const login = settings.shell_mode === 'login' || (settings.shell_mode === 'auto' && process.platform === 'darwin')
  return [program, login && LOGIN_SHELLS.has(path.basename(program)) ? ['-l'] : []]
}

let wsl: Promise<boolean> | null = null

/** The shells to offer in the settings, and whether this computer has them. */
export async function shellChoices(): Promise<[choice: ShellChoice, available: boolean][]> {
  if (!WINDOWS) return [['system', true], ['custom', true]]
  // `wsl.exe` is there also when no Linux is.
  wsl ??= capture('wsl.exe', ['--status'], { cwd: os.tmpdir(), limit: 10_000 }).then((r) => r.success, () => false)
  return [['system', true], ['power_shell', true], ['cmd', true], ['wsl', await wsl], ['custom', true]]
}
