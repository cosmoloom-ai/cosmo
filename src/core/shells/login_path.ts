import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import * as home from '../home'
import { childEnded, ProcessTree, spawn } from '../process'

/**
 * A desktop app started from Finder, the Dock or a Linux launcher gets the session's minimal PATH, without the folders where
 * agent CLIs live (Homebrew, npm and nvm, `~/.cargo/bin`, `~/.local/bin`). The user's shell knows them.
 */

const ANSWER_MS = 5_000

/**
 * Take over the PATH of the user's login shell, its folders first. Nothing to do on Windows and when started from a terminal.
 * Until it is done programs may not be found: look for agents, and start terminals, after it.
 */
export async function importLoginShellPath(): Promise<void> {
  if (process.platform === 'win32' || process.stdin.isTTY) return
  const found = await askShell(userShell(), ANSWER_MS)
  if (found) process.env.PATH = combinePaths(found, process.env.PATH ?? '')
}

/** The shell the user logs in with (not on Windows). */
export function userShell(): string {
  const shell = process.env.SHELL?.trim()
  if (shell) return shell
  try {
    return os.userInfo().shell || '/bin/sh'
  } catch {
    // A user without an entry, in a container.
    return '/bin/sh'
  }
}

/** The PATH that `shell` has as an interactive login shell; null when it does not say within `limit` milliseconds. */
export function askShell(shell: string, limit: number): Promise<string | null> {
  // What the user's profile prints must not be taken for the answer.
  const token = randomUUID()
  const [begin, end] = markers(token)
  const script = `printf '%s' '${begin}'; /usr/bin/env -0; printf '%s' '${end}'`
  return new Promise((resolve) => {
    const child = spawn(shell, ['-i', '-l', '-c', script], { cwd: home.dir(), env: { COSMO_SHELL_ENV_PROBE: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })
    const tree = child.pid ? ProcessTree.contain(child.pid, childEnded(child)) : null
    const seen: Buffer[] = []
    const done = (): void => {
      clearTimeout(timer)
      child.stdout!.destroy()
      tree?.kill()
      resolve(pathBetweenMarkers(Buffer.concat(seen).toString('utf8'), token))
    }
    const timer = setTimeout(done, limit)
    child.on('error', done)
    // A job the profile left in the background may keep the pipe open: the marker ends the answer.
    child.stdout!.on('data', (chunk: Buffer) => {
      seen.push(chunk)
      if (Buffer.concat(seen.slice(-2)).includes(end)) done()
    })
    child.stdout!.on('end', done)
  })
}

export const markers = (token: string): [begin: string, end: string] => [`<<cosmo-env-begin-${token}>>`, `<<cosmo-env-end-${token}>>`]

/** The `PATH` of the environment between the markers, its entries with NUL between them. */
export function pathBetweenMarkers(output: string, token: string): string | null {
  const [begin, end] = markers(token)
  const from = output.indexOf(begin)
  const to = output.indexOf(end, from)
  if (from < 0 || to < 0) return null
  const entry = output.slice(from + begin.length, to).split('\0').find((line) => line.startsWith('PATH='))
  return entry?.slice('PATH='.length) || null
}

/** The folders of `first`, then those only `second` has. */
export const combinePaths = (first: string, second: string): string =>
  [...new Set([...first.split(path.delimiter), ...second.split(path.delimiter)])].filter(Boolean).join(path.delimiter)
