import { quote as powershell } from '../powershell'

/**
 * Dropped or copied files as the shell of a terminal reads them: quoted where needed, a space after each, never Enter.
 * null when one cannot be pasted safely: a line break would be Enter, even inside quotes.
 */
export function quotePaths(paths: readonly string[], windows: boolean): string | null {
  if (!paths.length || paths.some((p) => !p || /\p{Cc}/u.test(p))) return null
  const plain = windows ? /^[\w/.\-+=:@%~]+$/ : /^[\w/.\-+=:@%~,]+$/
  const quoted = (p: string): string => (windows ? powershell(p) : `'${p.replaceAll("'", "'\\''")}'`)
  return paths.map((p) => `${plain.test(p) ? p : quoted(p)} `).join('')
}
