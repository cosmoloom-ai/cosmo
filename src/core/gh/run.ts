import { NotTrusted } from '../git_trust'
import { t } from '../i18n'
import { run, RunError, which, type RunOptions } from '../process'
import { clip } from '../session/types'
import { at } from './shape'

/** Longest a `gh` call may take before it is killed. */
export const LIMIT = 30_000

/** Never prompt, never page, never check for updates, plain output. */
export const ENV = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_PAGER: '', PAGER: '', NO_COLOR: '1', GH_SPINNER_DISABLED: '1' }

const KEYS = {
  missing: 'gh.missing',
  not_logged_in: 'gh.logged_out',
  no_remote: 'gh.no_remote',
  timed_out: 'gh.timed_out',
  not_trusted: 'gh.not_trusted',
  other: 'gh.failed'
} as const

const SIGNED_OUT = /gh auth login|not logged in/i
const NO_REMOTE = /no git remotes|none of the git remotes|not a git repository|could not determine base repo/i

/** Why GitHub data is not there; the message is one translated line (`value`: what `gh` itself said). */
export class GhError extends Error {
  constructor(
    readonly kind: keyof typeof KEYS,
    readonly value = ''
  ) {
    super(value || t(KEYS[kind]))
    this.name = 'GhError'
  }

  key(): string {
    return KEYS[this.kind]
  }

  /** What went wrong in a `gh` call that threw `error`. */
  static classify(error: unknown): GhError {
    if (error instanceof GhError) return error
    if (error instanceof NotTrusted) return new GhError('not_trusted')
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof RunError) {
      if (error.kind === 'not_started') return new GhError('missing')
      if (error.kind === 'timed_out') return new GhError('timed_out')
      if (error.code === 4 || SIGNED_OUT.test(message)) return new GhError('not_logged_in')
      if (NO_REMOTE.test(message)) return new GhError('no_remote')
    }
    return new GhError('other', clip(message.split('\n').find((line) => line.trim())?.trim() ?? '', 200))
  }
}

export const available = (): boolean => which('gh') !== null

/** `input`: what `gh` reads from its standard input; `tail`: keep only the last this many bytes of what it prints. */
export type GhOptions = Pick<RunOptions, 'input' | 'limit' | 'tail' | 'signal'>

/** The raw call, for callers that read the error themselves: throws what `process.run` throws. */
export async function runGh(cwd: string, args: string[], options?: GhOptions): Promise<string> {
  if (!available()) throw new GhError('missing')
  return run('gh', args, { cwd, env: ENV, limit: LIMIT, ...options })
}

/** What `gh` prints; throws a `GhError`. */
export async function gh(cwd: string, args: string[], options?: GhOptions): Promise<string> {
  try {
    return await runGh(cwd, args, options)
  } catch (error) {
    throw GhError.classify(error)
  }
}

export function parseJson(text: string): unknown {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new GhError('other', `unexpected gh output: ${(error as Error).message}`)
  }
  const message = at(value, 'errors.0.message')
  if (typeof message === 'string') throw new GhError('other', clip(message, 200))
  return value
}

/** One JSON value per line (what `--jq` prints). */
export const parseLines = (text: string): unknown[] => text.split('\n').filter((line) => line.trim()).map(parseJson)

export const ghJson = async (cwd: string, args: string[], options?: GhOptions): Promise<unknown> => parseJson(await gh(cwd, args, options))

type Variables = Record<string, string | number>

function queryArgs(query: string, variables: Variables): string[] {
  const args = ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}']
  // `-F` reads numbers as numbers, but also `@file` and `{owner}`: text goes through `-f`.
  for (const [name, value] of Object.entries(variables)) args.push(typeof value === 'number' ? '-F' : '-f', `${name}=${value}`)
  return [...args, '-f', `query=${query}`]
}

/** Ask a query about the checkout's repository: `gh` fills in `$owner` and `$name`. */
export const query = (cwd: string, text: string, variables: Variables): Promise<unknown> => ghJson(cwd, queryArgs(text, variables))

/** The same for a query with `$endCursor` and one `pageInfo`: every page of the answer. */
export const queryPages = async (cwd: string, text: string, variables: Variables): Promise<unknown[]> =>
  parseLines(await gh(cwd, [...queryArgs(text, variables), '--paginate', '--jq', '.']))

/** Run a mutation; its variables go through standard input, so they can be of any length. */
export const mutate = (cwd: string, text: string, variables: Variables): Promise<unknown> =>
  ghJson(cwd, ['api', 'graphql', '--input', '-'], { input: JSON.stringify({ query: text, variables }) })
