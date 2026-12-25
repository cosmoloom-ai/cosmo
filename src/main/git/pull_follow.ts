import { isTrusted } from '../../core/config/workspace_trust'
import { headCommit, samePath } from '../../core/git'
import { readBounded } from '../../core/git/read'
import { now } from '../../core/model'
import { type RunInfo, RunState } from '../../core/orchestrator'
import { commitMessageOf, type Follow, followsOf, forget, keep, MOST_TRIES, nextFor, requestFor, settledBefore, type Standing, type Stop, type Work } from '../../core/pull_follow'
import * as remote from '../../core/remote'
import { commitFiles } from '../../core/review/commit'
import { CommitFailure, fetch, pull, push } from '../../core/source_control'
import { logWarn } from '../../core/store'
import { Emitter } from '../../core/util/emitter'
import type { FollowRow, FollowState, FollowWord } from '../../shared/pull_follow'
import type { Notices } from '../notices'
import { text, why } from '../text'
import type { Git } from './index'
import { folderOf, noCheckout } from './places'
import { tellAgent } from './tell'

/** How often GitHub is asked: while something is to come soon, and when all is quiet. It tells nobody by itself. */
const SOON_MS = Number(process.env.COSMO_TEST && process.env.COSMO_FOLLOW_MS) || 60_000
const QUIET_MS = Number(process.env.COSMO_TEST && process.env.COSMO_FOLLOW_MS) || 3 * 60_000

/** What an agent was asked, until its turn is over. */
interface Asked extends Work {
  run: string
  folder: string
  branch: string
  head: string
}

interface Entry {
  root: string
  follow: Follow
  word: FollowWord
  detail: string
  timer: NodeJS.Timeout | null
  looking: boolean
  asked: Asked | null
}

/** A pull request of a project, by its repository on this computer. */
export interface PullKey {
  root: string
  cwd: string
  number: number
}

const keyOf = ({ root, cwd, number }: PullKey): string => `${root}\0${cwd}\0${number}`
const OFF: FollowState = { on: false, word: null, detail: '', tries: 0, most: MOST_TRIES, run: null }

/**
 * Follows the pull requests the user chose, also when nobody looks at them: what their checks and their reviewers find goes to the agent of the
 * branch, and what that changed is committed and pushed. It stops after a few tries and never merges. An agent works only in a checkout without
 * other work in it, so that nothing is pushed that is not its own.
 */
export class PullFollows extends Emitter<{ change: { root: string } }> {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly git: Git, private readonly notices: Notices) {
    super()
    git.workspaces.on('change', () => this.sync())
    git.sessions.on('run', ({ root, id }) => {
      const state = git.sessions.run(root, id)?.state
      if (state && RunState.isBusy(state)) return
      for (const entry of this.entries.values()) if (entry.root === root && (entry.asked?.run === id || entry.word === 'wait_agent')) void this.go(entry)
    })
    this.sync()
  }

  of({ root, cwd, number }: PullKey): FollowState {
    const entry = this.entries.get(keyOf({ root, cwd, number }))
    if (entry) return stateOf(entry)
    const stopped = followsOf(root).find((one) => one.number === number && samePath(one.cwd, cwd))
    return stopped ? { ...OFF, word: stopped.stopped?.why ?? 'looking', detail: stopped.stopped?.detail ?? '', tries: stopped.tries, run: stopped.run } : OFF
  }

  all(root: string): FollowRow[] {
    return followsOf(root).map(({ cwd, number }) => ({ cwd, number, ...this.of({ root, cwd, number }) }))
  }

  /** From now on an agent takes care of it. What can be known to stand in the way is said at once. */
  async start(key: PullKey): Promise<void> {
    const { root, cwd, number } = key
    if (this.entries.has(keyOf(key))) return
    if (!isTrusted(root) || remote.placeOf(root) !== null) throw new Error(text('follow.cannot'))
    const { standing } = await this.look(key)
    if (standing.state !== 'open') throw new Error(text('follow.not_open', { n: number }))
    const folder = await folderOf(cwd, standing.branch)
    if (folder === null) throw noCheckout(standing.branch)
    const before = followsOf(root).find((one) => one.number === number && samePath(one.cwd, cwd))
    const seen = before?.seen ?? settledBefore(standing.comments, Number(await readBounded(folder, ['log', '-1', '--format=%ct'])))
    if (this.entries.has(keyOf(key))) return
    const follow: Follow = { cwd, number, tries: 0, run: before?.run ?? null, given: null, seen, owes: false, stopped: null }
    keep(root, follow)
    this.add(root, follow)
    this.emit('change', { root })
  }

  /** What an agent is at stays with it: nothing of that is committed any more. */
  end({ root, cwd, number }: PullKey): void {
    this.drop(keyOf({ root, cwd, number }))
    forget(root, { cwd, number })
    this.emit('change', { root })
  }

  /** The open workspaces are the ones whose pull requests are followed. */
  private sync(): void {
    const roots = new Set(this.git.workspaces.all().map(({ root }) => root))
    for (const [key, { root }] of this.entries) if (!roots.has(root)) this.drop(key)
    for (const root of roots) {
      if (!isTrusted(root)) continue
      for (const follow of followsOf(root)) if (!follow.stopped && !this.entries.has(keyOf({ root, ...follow }))) this.add(root, follow)
    }
  }

  private add(root: string, follow: Follow): void {
    const entry: Entry = { root, follow, word: 'looking', detail: '', timer: null, looking: false, asked: null }
    this.entries.set(keyOf({ root, ...follow }), entry)
    void this.go(entry)
  }

  private drop(key: string): void {
    const timer = this.entries.get(key)?.timer
    if (timer) clearTimeout(timer)
    this.entries.delete(key)
  }

  /** The user may have turned it off, or closed the project, while something was waited for. */
  private isOn(entry: Entry): boolean {
    return this.entries.get(keyOf({ root: entry.root, ...entry.follow })) === entry
  }

  private async go(entry: Entry): Promise<void> {
    if (entry.looking) return
    entry.looking = true
    if (entry.timer) clearTimeout(entry.timer)
    let word: FollowWord
    let detail = ''
    try {
      word = await (entry.asked ? this.finish(entry, entry.asked) : this.next(entry))
    } catch (e) {
      ;[word, detail] = ['unread', why(e)]
    }
    entry.looking = false
    if (!this.isOn(entry)) return
    entry.timer = setTimeout(() => void this.go(entry), word === 'quiet' || word === 'stuck' || word === 'unread' ? QUIET_MS : SOON_MS)
    if (entry.word === word && entry.detail === detail) return
    Object.assign(entry, { word, detail })
    this.emit('change', { root: entry.root })
    // What the page of the pull request shows is as old as its last look.
    this.git.forges.emit('change', { root: entry.root })
  }

  private async look({ cwd, number }: Pick<PullKey, 'cwd' | 'number'>) {
    const pulls = (await this.git.forges.open(cwd, 'github')).pulls!
    return { standing: await pulls.standing!(String(number)), logs: pulls.logs! }
  }

  private async next(entry: Entry): Promise<FollowWord> {
    const { root, follow } = entry
    const { standing, logs } = await this.look(follow)
    const next = nextFor(follow, standing, now())
    if (!this.isOn(entry)) return 'quiet'
    if (next.kind === 'over') {
      this.end({ root, ...follow })
      return 'quiet'
    }
    if (next.kind === 'work') return this.ask(entry, standing, next, logs)
    if (follow.owes && standing.passed) {
      this.save(entry, { owes: false })
      this.notices.say({ title: text('follow.passed', { n: follow.number }), text: text('follow.passed_hint'), root, run_id: follow.run })
    }
    // What was pushed takes a moment to show on GitHub: until then it still has the commit that failed.
    return next.kind === 'running' || (next.kind === 'stuck' && follow.owes) ? 'checks' : next.kind
  }

  private async ask(entry: Entry, standing: Standing, work: Work, logs: (broken: Work['broken']) => Promise<string>): Promise<FollowWord> {
    const { root, follow } = entry
    if (follow.tries >= MOST_TRIES) return this.stop(entry, 'tries', '')
    const folder = await folderOf(follow.cwd, standing.branch)
    if (folder === null) return 'wait_checkout'
    const top = this.git.checkouts.top(folder)
    const there = (): RunInfo[] => this.git.sessions.of(root).runs().filter(({ cwd }) => samePath(cwd || root, top))
    const isBusy = (): boolean => there().some(({ state }) => state === 'queued' || RunState.isBusy(state))
    if (isBusy()) return 'wait_agent'
    const held = await this.git.inTurn(top, () => this.level(root, folder, standing))
    if (held) return held
    const prompt = requestFor(standing, work, work.broken.length > 0 ? await logs(work.broken) : '', top)
    // Reading the logs took its time.
    if (!this.isOn(entry)) return 'quiet'
    if (isBusy()) return 'wait_agent'
    // The one that wrote it knows why it is as it is; what has nothing to do with this branch is not woken for it.
    const own = there().filter((run) => run.parent === null && !run.limited && (RunState.isLive(run.state) || (run.resumable && run.branch === standing.branch)))
    const run = tellAgent(this.git, {
      root, cwd: folder, run: (own.find(({ id }) => id === follow.run) ?? own.find(({ state }) => RunState.isLive(state)) ?? own[0])?.id ?? null, anew: own.length === 0,
      title: text('follow.agent_title', { n: follow.number }), prompt, action: work.broken.length > 0 ? 'fixChecks' : 'resolveComments'
    })
    entry.asked = { ...work, run, folder, branch: standing.branch, head: standing.head }
    this.save(entry, { tries: follow.tries + 1, run })
    return 'working'
  }

  /** Brings the checkout to the commit that is on GitHub; what stands in the way of that, or null. */
  private async level(root: string, folder: string, { branch, head }: Standing): Promise<FollowWord | null> {
    const at = { root, cwd: folder }
    const top = this.git.checkouts.top(folder)
    const heldBy = async (): Promise<FollowWord | null> => {
      const { state } = await this.git.changes.fresh(at)
      if (state.branch !== branch) return 'wait_checkout'
      if (state.changes > 0 || state.operation) return 'wait_changes'
      return !state.upstream || state.upstream.ahead > 0 ? 'wait_push' : null
    }
    await fetch(top)
    const held = await heldBy()
    if (held) return held
    if ((await headCommit(top)) !== head) {
      await pull(top)
      this.git.checkouts.changed(folder)
    }
    // GitHub's answer may be older than what was fetched: it is asked again soon.
    return (await headCommit(top)) === head ? null : 'checks'
  }

  /** Its turn is over: what it changed goes to the pull request. */
  private async finish(entry: Entry, asked: Asked): Promise<FollowWord> {
    const { root, follow } = entry
    const outcome = this.git.sessions.of(root).outcome(asked.run)
    if (outcome === 'at_work' || this.git.sessions.run(root, asked.run)?.starting) return 'working'
    entry.asked = null
    if (outcome === null || outcome === 'rests') return this.stop(entry, 'failed', text('follow.interrupted'))
    if (!outcome.ok) return this.stop(entry, 'failed', outcome.text)
    this.save(entry, { given: asked.broken.length > 0 ? asked.head : follow.given, seen: [...new Set([...follow.seen, ...asked.keys])] })
    try {
      if (await this.git.inTurn(this.git.checkouts.top(asked.folder), () => this.send(entry, asked, commitMessageOf(outcome.text, asked, follow.number)))) {
        this.save(entry, { owes: true })
        return 'checks'
      }
    } catch (e) {
      return this.stop(entry, 'failed', e instanceof CommitFailure ? e.summary : why(e))
    }
    if (!this.isOn(entry)) return 'quiet'
    this.save(entry, { owes: false })
    this.notices.say({ title: text('follow.unchanged', { n: follow.number }), text: text('follow.unchanged_hint'), root, run_id: asked.run })
    return asked.broken.length > 0 ? 'stuck' : 'quiet'
  }

  /** Commits what the agent changed and pushes it; false when there is nothing. */
  private async send({ root }: Entry, { folder, branch, run }: Asked, message: string): Promise<boolean> {
    const at = { root, cwd: folder }
    const { checkouts, changes, pulls, forges } = this.git
    const top = checkouts.top(folder)
    try {
      if ((await changes.fresh(at)).state.branch !== branch) throw new Error(text('follow.other_branch', { branch }))
      const { files, only } = await changes.plan(at, run)
      if (files > 0) await commitFiles(top, message, only)
      if (((await changes.fresh(at)).state.upstream?.ahead ?? 0) === 0) return false
      await push(top)
      return true
    } finally {
      checkouts.changed(folder)
      forges.emit('change', { root })
      void pulls.refresh(root, top, branch)
    }
  }

  private save(entry: Entry, more: Partial<Follow>): void {
    Object.assign(entry.follow, more)
    if (this.isOn(entry)) keep(entry.root, entry.follow)
  }

  /** Nothing more is done until the user turns it on again. */
  private stop(entry: Entry, reason: Stop, detail: string): FollowWord {
    const { root, follow } = entry
    if (!this.isOn(entry)) return reason
    this.save(entry, { stopped: { why: reason, detail } })
    this.drop(keyOf({ root, ...follow }))
    logWarn(`pull request #${follow.number} is not followed any more: ${reason} ${detail}`)
    this.notices.say({ title: text('follow.stopped', { n: follow.number }), text: detail || text('follow.tries_used', { n: follow.tries }), kind: 'failed', root, run_id: follow.run }, 'done')
    this.emit('change', { root })
    return reason
  }
}

const stateOf = ({ follow, word, detail }: Entry): FollowState => ({ on: true, word, detail, tries: follow.tries, most: MOST_TRIES, run: follow.run })
