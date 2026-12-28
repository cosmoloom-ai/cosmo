import path from 'node:path'
import { quote as powershell } from '../powershell'
import { splitUnc } from '../remote/wsl'

/** What reads a line in a terminal: the quotes of one are letters to another. */
type Reader = 'power_shell' | 'cmd' | 'unix'

/** `program`: what the terminal runs; null, not known: what this computer comes with. */
function readerOf(program: string | null, windows: boolean): Reader {
  const name = path.win32.basename(program ?? (windows ? 'powershell' : 'sh')).toLowerCase().replace(/\.exe$/, '')
  return name === 'pwsh' || name === 'powershell' ? 'power_shell' : name === 'cmd' ? 'cmd' : 'unix'
}

const QUOTED: Record<Reader, (p: string) => string> = {
  power_shell: powershell,
  // No name on Windows has a double quote.
  cmd: (p) => `"${p}"`,
  unix: (p) => `'${p.replaceAll("'", "'\\''")}'`
}

/** A file of Windows as the Linux in WSL knows it. */
const inWsl = (p: string): string => splitUnc(p)?.path ?? p.replace(/^([a-z]):[\\/]/i, (_, drive: string) => `/mnt/${drive.toLowerCase()}/`).replaceAll('\\', '/')

/**
 * Dropped or copied files as the shell of a terminal reads them: quoted where needed, a space after each, never Enter.
 * null when one cannot be pasted safely: a line break would be Enter, even inside quotes.
 */
export function quotePaths(paths: readonly string[], program: string | null, windows = process.platform === 'win32'): string | null {
  if (!paths.length || paths.some((p) => !p || /\p{Cc}/u.test(p))) return null
  const reader = readerOf(program, windows)
  const plain = reader === 'unix' ? /^[\w/.\-+=:@%~,]+$/ : /^[\w/.\-+=:@%~]+$/
  const named = windows && /(^|[\\/])wsl(\.exe)?$/i.test(program ?? '') ? paths.map(inWsl) : paths
  return named.map((p) => `${plain.test(p) ? p : QUOTED[reader](p)} `).join('')
}
