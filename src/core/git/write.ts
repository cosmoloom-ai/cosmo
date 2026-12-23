import { setTimeout as sleep } from 'node:timers/promises'
import { NotTrusted } from '../git_trust'
import { run as start } from '../process'
import { clip } from '../session/types'
import { limiter, type Limiter, Turns } from '../util/async'
import { comparable, canonical, reason } from '../util/paths'
import { repository } from './places'

/** Longest a local command may take, the repository's hooks included. */
export const LOCAL_LIMIT = 600_000
/** Longest one that talks to a remote may take. */
export const NET_LIMIT = 180_000

/** No editor opens: git's own message is taken. */
const NO_EDITOR = { GIT_MERGE_AUTOEDIT: 'no', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' }

export interface GitOptions {
  limit?: number
  /** An error with only the line that tells, not all git said. */
  brief?: boolean
  signal?: AbortSignal
}

/** Commands that hold the checkout's index: two at once, and the second would fail on its lock. */
const ONE_AT_A_TIME = new Set(['add', 'apply', 'checkout', 'cherry-pick', 'clean', 'commit', 'merge', 'pull', 'read-tree', 'rebase', 'reset', 'restore', 'revert', 'rm', 'stash', 'switch'])
/** Those that have done nothing yet when they fail on that lock, so they can be tried again. */
const LOCK_FIRST = new Set(['add', 'apply', 'checkout', 'commit', 'read-tree', 'reset', 'restore', 'rm', 'switch'])
/** Longest an agent's own git, or an editor's, is waited for. */
const PATIENCE_MS = 3000
const PAUSE_MS = 80

/** Waits for another program that holds the index for a moment. Its lock is never taken away: it may still be at work. */
async function patiently(git: () => Promise<string>): Promise<string> {
  const end = Date.now() + PATIENCE_MS
  for (;;) {
    try {
      return await git()
    } catch (e) {
      if (!/index\.lock\b/.test(reason(e)) || Date.now() > end) throw e
      await sleep(PAUSE_MS)
    }
  }
}

const queues = new Map<string, Limiter>()

function queueOf(cwd: string): Limiter {
  const key = comparable(canonical(cwd))
  let queue = queues.get(key)
  if (!queue) queues.set(key, (queue = limiter(1)))
  return queue
}

const turns = new Map<string, Turns>()

/**
 * Of the worktrees of one repository several are made at once, but none while one is taken away: git would clear away what it knows of
 * a worktree that is only half made.
 */
function worktreeTurn(cwd: string, args: readonly string[], git: () => Promise<string>): Promise<string> {
  const key = comparable(canonical(repository(cwd)?.common_dir ?? cwd))
  let of = turns.get(key)
  if (!of) turns.set(key, (of = new Turns()))
  return of.run(!args.includes('add'), git)
}

/** Run a git command that changes something. Those on one checkout's index wait for each other. */
export async function run(cwd: string, args: readonly string[], { limit = LOCAL_LIMIT, brief = false, signal }: GitOptions = {}): Promise<string> {
  const git = (): Promise<string> => start('git', ['-c', 'core.quotepath=false', ...args], { cwd, env: NO_EDITOR, limit, signal })
  const command = args.find((arg) => !arg.startsWith('-')) ?? ''
  try {
    if (command === 'worktree') return await worktreeTurn(cwd, args, git)
    return await (ONE_AT_A_TIME.has(command) ? queueOf(cwd)(() => (LOCK_FIRST.has(command) ? patiently(git) : git())) : git())
  } catch (e) {
    if (e instanceof NotTrusted) throw e
    throw new Error(brief ? tellingLine(reason(e)) : clip(reason(e).trim(), 2000), { cause: e })
  }
}

/** The line that says what went wrong: git's `fatal:`, `error:` or `! ` line, else the first one. */
export function tellingLine(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  return clip(lines.find((l) => /^(fatal:|error:|! )/.test(l)) ?? lines[0] ?? '', 240)
}
