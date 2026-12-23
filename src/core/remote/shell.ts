/** Writing commands for shells on other machines. Their login shell may be any (sh, bash, zsh, fish, csh…). */

/**
 * `s` as one word that every shell reads the same: single quotes, with `'` and `\` between them as `\'` and `\\` (fish would
 * take a `\\` inside single quotes as one).
 */
export function shQuote(s: string): string {
  if (/^[\w./:=@%+,-]+$/.test(s)) return s
  return s ? s.replace(/[^'\\]+|['\\]/g, (part) => (/^['\\]$/.test(part) ? `\\${part}` : `'${part}'`)) : "''"
}

/** A folder for `cd`: `~` and `~name` stay outside the quotes, so that the shell there knows them. */
export function shPath(p: string): string {
  const [, home, rest] = /^(~[\w.-]*)\/*(.*)$/s.exec(p) ?? []
  if (home === undefined) return shQuote(p)
  return rest ? `${home}/${shQuote(rest)}` : home
}

/** What `/bin/sh` runs to run the line in `word` (quoted for it) through the user's login shell, whose PATH finds their programs. */
export const throughLogin = (word: string): string =>
  // csh takes `-l` only alone.
  `s="\${SHELL:-/bin/sh}"; case "$s" in *csh) exec "$s" -c ${word};; *) exec "$s" -lc ${word};; esac`

/** The line for the login shell itself that has `/bin/sh` run `script`. */
export const remoteCommand = (script: string): string => `exec /bin/sh -c ${shQuote(script)}`

/** What a terminal there runs: `line` in the folder `path`, or the login shell. Without the folder a line does not run; a shell says so and starts at home. */
export function terminalScript(path: string, line: string | null): string {
  if (line !== null) return `cd ${shPath(path)} || exit; ${throughLogin(shQuote(line))}`
  const missing = shQuote(`cosmo: there is no ${path} on this machine; starting in your home folder`)
  return `cd ${shPath(path)} 2>/dev/null || echo ${missing} >&2; exec "\${SHELL:-/bin/sh}" -l`
}

/** A line that runs a program with variables set for it. Names a shell would not take are left out. */
export function commandLine(program: string, args: readonly string[], env: readonly (readonly [string, string])[]): string {
  const set = env.filter(([name]) => /^[A-Za-z_]\w*$/.test(name)).map(([name, value]) => `${name}=${value}`)
  return [...(set.length > 0 ? ['env', ...set] : []), program, ...args].map(shQuote).join(' ')
}
