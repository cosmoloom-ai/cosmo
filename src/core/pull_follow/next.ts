import { CommentGroup, parseTime, type ReviewComment } from '../gh'
import type { Follow } from './book'

/** So often an agent is asked about one pull request; then the user has a look. */
export const MOST_TRIES = 3

/** Whoever reviews writes more than one comment: the last one has to be this old, in seconds. */
const SETTLES = 90

/** A failed check, and its page. */
export type Broken = [name: string, url: string]

/** Where a pull request stands on its host. */
export interface Standing {
  number: number
  title: string
  url: string
  branch: string
  state: 'open' | 'merged' | 'closed'
  /** Its last commit. */
  head: string
  /** The checks an agent can do something about; one that was cancelled is not among them. */
  broken: Broken[]
  running: boolean
  /** There are checks, and all of them passed. */
  passed: boolean
  comments: CommentGroup[]
}

/** What an agent is asked to do. */
export interface Work {
  broken: Broken[]
  comments: CommentGroup[]
  /** The names of the comments, for `seen`. */
  keys: string[]
}

/** `over`: merged or closed. `running`: its checks are not done. `settling`: somebody writes comments. `stuck`: what failed was given to an agent already. */
export type Next = { kind: 'over' | 'running' | 'settling' | 'stuck' | 'quiet' } | ({ kind: 'work' } & Work)

const keyOf = (comment: ReviewComment): string => comment.url ?? String(comment.id)
const saidIn = (group: CommentGroup): ReviewComment[] => (group.kind === 'thread' ? [group.root, ...group.replies] : [group.value])

/**
 * What asks for a change and was not given to an agent yet. Only from people who may write to the repository: anybody can comment on a public one,
 * and what stands there would steer an agent that writes and whose work is pushed.
 */
function openIn(groups: readonly CommentGroup[], seen: readonly string[]): CommentGroup[] {
  return groups.flatMap((group): CommentGroup[] => {
    const [first, ...others] = CommentGroup.resolved(group) ? [] : saidIn(group).filter(({ may_write, approves }) => may_write && !approves)
    if (!first || [first, ...others].every((comment) => seen.includes(keyOf(comment)))) return []
    return [group.kind === 'thread' ? { ...group, root: first, replies: others } : group]
  })
}

/** `now`: Unix seconds. */
export function nextFor({ given, seen }: Pick<Follow, 'given' | 'seen'>, { state, head, broken, running, comments }: Standing, now: number): Next {
  if (state !== 'open') return { kind: 'over' }
  const open = openIn(comments, seen)
  const said = open.flatMap(saidIn)
  if (said.some((comment) => now - (parseTime(comment.created_at) ?? 0) < SETTLES)) return { kind: 'settling' }
  // All that failed is given at once: a check that still runs may fail too.
  const failed = !running && given !== head ? broken : []
  if (failed.length > 0 || open.length > 0) return { kind: 'work', broken: failed, comments: open, keys: said.map(keyOf) }
  return { kind: running ? 'running' : broken.length > 0 ? 'stuck' : 'quiet' }
}

/** The comments that were settled when following begins: those beside the threads that are older than the last commit (Unix seconds). A thread says itself whether it is. */
export const settledBefore = (groups: readonly CommentGroup[], commit: number): string[] =>
  groups.flatMap((group) => (group.kind === 'standalone' && (parseTime(group.value.created_at) ?? 0) < commit ? [keyOf(group.value)] : []))
