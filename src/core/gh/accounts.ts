import * as home from '../home'
import { capture } from '../process'
import { available, ENV, gh, GhError, LIMIT } from './run'

/* Who is signed in to `gh`. Cosmo keeps nothing of it: the tokens are gh's own. Every call here is something the user asked for. */

export interface GhAccount {
  host: string
  name: string
  /** The one gh uses for this host. */
  active: boolean
  /** GitHub takes its sign-in. */
  works: boolean
  /** The variable its token comes from; signing out is up to whoever set it. */
  variable: string | null
}

/** Throws a `GhError` when there is no `gh`. */
export async function accounts(): Promise<GhAccount[]> {
  if (!available()) throw new GhError('missing')
  // It fails when one of several does not work, or none is there; earlier versions wrote all of it to the other output.
  const { stdout, stderr } = await capture('gh', ['auth', 'status'], { cwd: home.dir(), env: ENV, limit: LIMIT }).catch((error: unknown) => {
    throw GhError.classify(error)
  })
  return parseStatus(`${stdout}\n${stderr}`)
}

const IN = /Logged in to (\S+) (?:account|as) (\S+)(?: \(([^)]+)\))?/
const FAILED = /(?:Failed to log in to|Timeout trying to log in to) (\S+)(?: (?:account|using) (\S+))?(?: \(([^)]+)\))?/
/** Before there could be several accounts. */
const FAILED_BEFORE = /(\S+): authentication failed/

export function parseStatus(text: string): GhAccount[] {
  const found: GhAccount[] = []
  for (const line of text.split('\n')) {
    const works = IN.exec(line)
    const [, host, name, from] = works ?? FAILED.exec(line) ?? FAILED_BEFORE.exec(line) ?? []
    if (host) found.push({ host, name: name ?? '', active: true, works: works !== null, variable: /^[A-Z_]+$/.test(from ?? '') ? from! : null })
    else if (/Active account: false/.test(line) && found.length > 0) found.at(-1)!.active = false
  }
  return found
}

/** Signs in with a token, which goes to gh through its standard input. */
export async function signInWithToken(host: string, token: string): Promise<void> {
  await gh(home.dir(), ['auth', 'login', '--hostname', host, '--with-token'], { input: `${token.trim()}\n` })
}

export async function signOut({ host, name }: Pick<GhAccount, 'host' | 'name'>): Promise<void> {
  await gh(home.dir(), ['auth', 'logout', '--hostname', host, ...(name ? ['--user', name] : [])])
}
