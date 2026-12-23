import { t } from '../i18n'
import { RunError } from '../process'
import { GhError, ghJson, runGh } from './run'
import { list, num, shape, str } from './shape'

/** A new pull request, as the composer fills it in. */
export interface NewPr {
  /** The base branch on the host (`main`, not `origin/main`). */
  base: string
  /** The head branch (already pushed). */
  head: string
  title: string
  body: string
  draft: boolean
}

/** A pull request's number and URL. */
export type Created = [number: number, url: string]

const KEYS = {
  invalid: 'pr.err_invalid',
  gh: 'gh.failed',
  exists: 'pr.err_exists',
  rejected: 'pr.err_rejected',
  unconfirmed: 'pr.err_unconfirmed',
  failed: 'pr.err_failed'
} as const

/**
 * Why a pull request was not created: `invalid` (title or base missing, or the base is the head itself), `gh` (see `gh`),
 * `exists` (the branch has one already: `found`), `rejected` (GitHub refused the base, or there is nothing to compare),
 * `unconfirmed` (it timed out and may have been created after all), `failed`.
 */
export class CreateError extends Error {
  readonly gh: GhError | null
  readonly found: Created | null

  constructor(
    readonly kind: keyof typeof KEYS,
    { gh = null, found = null, detail = '' }: { gh?: GhError | null; found?: Created | null; detail?: string } = {}
  ) {
    super(gh?.message || detail || t(KEYS[kind]))
    this.name = 'CreateError'
    this.gh = gh
    this.found = found
  }

  static classify(error: unknown): CreateError {
    if (error instanceof RunError && error.kind === 'timed_out') return new CreateError('unconfirmed')
    if (error instanceof RunError && error.kind === 'failed') {
      const said = error.message
      // Checked first: these messages quote branch names, which may hold any of the words below.
      if (/already exists/i.test(said)) return new CreateError('exists', { found: parseCreated(said) })
      if (/validation failed|http 422|no commits between/i.test(said)) return new CreateError('rejected')
      if (/not logged|authentication|http 401/i.test(said)) return new CreateError('gh', { gh: new GhError('not_logged_in') })
      if (/timed out|timeout/i.test(said)) return new CreateError('unconfirmed')
    }
    const gh = GhError.classify(error)
    return gh.kind === 'other' ? new CreateError('failed', { detail: gh.value }) : new CreateError('gh', { gh })
  }
}

/** The last pull request URL in what `gh pr create` printed. */
export function parseCreated(output: string): Created | null {
  const found = [...output.matchAll(/https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/(\d+)/g)].at(-1)
  return found ? [Number(found[1]), found[0]] : null
}

const openPulls = list(shape({ number: num, title: str, url: str }))

/** The open pull request from `head` (into `base`), if there is exactly one. */
export async function openPull(cwd: string, head: string, base?: string): Promise<{ number: number; title: string; url: string } | null> {
  const into = base ? ['--base', base] : []
  const found = openPulls(await ghJson(cwd, ['pr', 'list', '--head', head, ...into, '--state', 'open', '--limit', '2', '--json', 'number,title,url']))
  return found.length === 1 ? found[0]! : null
}

/** Open a pull request; the head branch must be pushed already. Throws a `CreateError`. */
export async function createPr(cwd: string, pr: NewPr): Promise<Created> {
  const [base, head, title] = [pr.base.trim(), pr.head.trim(), pr.title.trim()]
  if (!base || !head || !title || head === base) throw new CreateError('invalid')

  const lookUp = async (): Promise<Created | null> => {
    const open = await openPull(cwd, head, base).catch(() => null)
    return open && [open.number, open.url]
  }
  const args = ['pr', 'create', '--base', base, '--head', head, '--title', title, '--body-file', '-', ...(pr.draft ? ['--draft'] : [])]
  let output: string
  try {
    output = await runGh(cwd, args, { limit: 60_000, input: pr.body })
  } catch (error) {
    const failure = CreateError.classify(error)
    if (failure.found || (failure.kind !== 'exists' && failure.kind !== 'unconfirmed')) throw failure
    const found = await lookUp()
    throw found ? new CreateError('exists', { found }) : failure
  }
  const created = parseCreated(output) ?? (await lookUp())
  if (!created) throw new CreateError('unconfirmed')
  return created
}
