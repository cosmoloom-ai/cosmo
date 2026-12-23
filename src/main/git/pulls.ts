import { type PullDetail, PullDetail as Detail, prForBranch } from '../../core/gh'
import type { PrKnown } from '../../core/source_control'
import { Emitter } from '../../core/util/emitter'
import type { PullBrief } from '../../shared/review'

/** What is known of a branch's pull request. */
export interface BranchPull {
  known: PrKnown
  pull: PullBrief | null
}

/** An answer is good for this long; while checks run, for less. */
const KEEP_MS = 60_000
const KEEP_RUNNING_MS = 20_000
/** Branches, and checkouts, that are remembered. */
const MOST = 300
/** How often somebody who looks at a branch looks whether its answer is old. */
const LOOK_MS = 5000
/** Checks that ran this long without an end may never have one. */
const LONGEST_MS = 2 * 3_600_000

interface Entry extends BranchPull {
  at: number
  asking: boolean
  /** Since when its checks were seen to run. */
  since: number | null
}

/** A branch in a checkout of a project. */
interface Place {
  root: string
  top: string
  branch: string
}

interface Events {
  change: { top: string }
  /** More of an open pull request's checks failed than before. */
  failed: { root: string; top: string; pull: PullBrief }
}

export function briefOf(pull: PullDetail): PullBrief {
  const [passed, failed, running] = Detail.checkCounts(pull)
  const state = pull.state.toLowerCase()
  return {
    number: pull.number, title: pull.title, url: pull.url, state: state === 'merged' || state === 'closed' ? state : 'open', draft: pull.is_draft,
    checks: { passed, failed, running }, review: pull.review_decision, conflicts: pull.mergeable === 'CONFLICTING'
  }
}

/** The pull requests of the branches on screen: GitHub is asked only for those somebody looks at, and for those whose checks they saw running. */
export class Pulls extends Emitter<Events> {
  private readonly entries = new Map<string, Entry>()
  /** The branch last asked about in each checkout. */
  private readonly branches = new Map<string, Place>()

  /** `inFront`: the user works in Cosmo. In the background nothing is asked for. */
  constructor(private readonly inFront: () => boolean) {
    super()
  }

  /** What is known now; asks GitHub when that is old, and tells with `change`. */
  of(root: string, top: string, branch: string | null): BranchPull {
    if (branch === null) return { known: 'none', pull: null }
    const place = { root, top, branch }
    const key = keyOf(place)
    this.branches.set(top, place)
    const entry = this.entries.get(key)
    if (!entry || (!entry.asking && performance.now() - entry.at > lifeOf(entry))) void this.ask(place)
    return entry ?? { known: 'loading', pull: null }
  }

  /** Calls back when more is known of the checkout's branch, and keeps asking as long as somebody looks: checks end without a word. */
  follow(top: string, changed: () => void): () => void {
    const stop = this.on('change', (event) => event.top === top && changed())
    const timer = setInterval(() => {
      const place = this.branches.get(top)
      if (place && this.inFront()) this.of(place.root, top, place.branch)
    }, LOOK_MS)
    return () => {
      stop()
      clearInterval(timer)
    }
  }

  /** Asks again, after something was pushed, opened or merged. */
  async refresh(root: string, top: string, branch: string): Promise<void> {
    await this.ask({ root, top, branch })
  }

  private async ask(place: Place): Promise<void> {
    const { root, top, branch } = place
    const key = keyOf(place)
    const before = this.entries.get(key)
    const mine: Entry = { known: before?.known ?? 'loading', pull: before?.pull ?? null, at: performance.now(), asking: true, since: before?.since ?? null }
    this.entries.set(key, mine)
    for (const kept of [this.entries, this.branches]) if (kept.size > MOST) kept.delete(kept.keys().next().value!)
    let found: BranchPull
    try {
      const pull = await prForBranch(top, branch)
      found = pull ? { known: briefOf(pull).state, pull: briefOf(pull) } : { known: 'none', pull: null }
    } catch {
      // A moment without a network does not take back what was known.
      found = before?.pull ? before : { known: 'unavailable', pull: null }
    }
    // A later question has the word.
    if (this.entries.get(key) !== mine) return
    const { pull } = found
    const since = isRunning(found) ? (before?.since ?? performance.now()) : null
    this.entries.set(key, { ...found, at: performance.now(), asking: false, since })
    this.emit('change', { top })
    if (pull?.state === 'open' && before?.pull?.number === pull.number && pull.checks.failed > before.pull.checks.failed) this.emit('failed', { root, top, pull })
    if (since !== null && performance.now() - since < LONGEST_MS) this.askLater(place)
  }

  /** Checks end without a word: it is asked for that also when nobody looks at the branch any more. */
  private askLater(place: Place): void {
    setTimeout(() => {
      const entry = this.entries.get(keyOf(place))
      // Somebody who looks at it asked in the meantime, and goes on from there.
      if (!entry || entry.asking || performance.now() - entry.at < KEEP_MS - 1000) return
      if (this.inFront()) void this.ask(place)
      else this.askLater(place)
    }, KEEP_MS).unref()
  }
}

const keyOf = ({ top, branch }: Place): string => `${top}\0${branch}`
const isRunning = ({ pull }: BranchPull): boolean => pull?.state === 'open' && pull.checks.running > 0
const lifeOf = (entry: BranchPull): number => (isRunning(entry) ? KEEP_RUNNING_MS : KEEP_MS)
