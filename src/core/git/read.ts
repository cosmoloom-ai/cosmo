import { asking, mayRun, NotTrusted } from '../git_trust'
import { run, runBytes } from '../process'
import { limiter, SharedCalls } from '../util/async'

/**
 * How Cosmo asks git something by itself, to show it: bounded in time and in number, and shared by all who ask the same
 * at the same moment.
 */

/** A git that hangs (a network folder, a lock) ends instead of holding every later refresh. */
const READ_LIMIT_MS = 30_000
const AT_ONCE = 8

/**
 * Paths as they are, not as octal escapes in quotes; none of the programs a repository's config can name for git to start
 * on a read (a file system monitor, an external diff, a text conversion, a signature check): nobody asked for them.
 */
const CONFIG = ['core.quotepath=false', 'core.fsmonitor=false', 'log.showSignature=false', 'log.showRoot=true', 'color.ui=false'].flatMap((c) => ['-c', c])
const SAFE_OPTIONS: Record<string, string[]> = {
  diff: ['--no-ext-diff', '--no-textconv', '--no-color'],
  log: ['--no-ext-diff', '--no-textconv', '--no-color'],
  show: ['--no-ext-diff', '--no-textconv', '--no-color'],
  blame: ['--no-ext-diff', '--no-textconv']
}

function safeArgs(args: readonly string[]): string[] {
  // The subcommand follows git's own options.
  const at = args.findIndex((arg) => !arg.startsWith('-'))
  return [...CONFIG, ...args.slice(0, at + 1), ...(SAFE_OPTIONS[args[at] ?? ''] ?? []), ...args.slice(at + 1)]
}

const bounded = limiter(AT_ONCE)
const shared = new SharedCalls()

/** What `git <args>` prints. Throws `NotTrusted` where git may not run, `RunError` when it fails. */
export async function readBounded(cwd: string, args: readonly string[], limit = READ_LIMIT_MS): Promise<string> {
  // Asked here: the answer may be shared with someone who may ask more than this caller.
  if (!mayRun(cwd)) throw new NotTrusted(cwd)
  const key = [asking(), cwd, limit, ...args].join('\0')
  return shared.run(key, () => run('git', safeArgs(args), { cwd, limit }), bounded)
}

/** `readBounded` with the bytes as they are. */
export const readBytes = (cwd: string, args: readonly string[]): Promise<Buffer> =>
  bounded(() => runBytes('git', safeArgs(args), { cwd, limit: READ_LIMIT_MS }))

/**
 * What `git add` and `git stash` are given for everything but Cosmo's own folder. Where the user ignores that folder it is not named:
 * git fails on an ignored path even when it is one to leave out, after it did half of the work.
 */
export async function allButCosmo(top: string): Promise<string[]> {
  const isIgnored = await readBounded(top, ['check-ignore', '-q', '.cosmo']).then(() => true, () => false)
  return ['--', '.', ...(isIgnored ? [] : [':(exclude).cosmo'])]
}

/** The lines of a list git prints. */
export const linesOf = (text: string): string[] => text.split('\n').map((l) => l.trim()).filter(Boolean)

/** `rev`, only if git cannot read it as an option. */
export function safeRev(rev: string): string {
  const text = rev.trim()
  if (!text || text.startsWith('-') || /\s/.test(text)) throw new Error('invalid revision')
  return text
}
