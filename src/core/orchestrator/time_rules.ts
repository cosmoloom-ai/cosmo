import { t, tf } from '../i18n'
import { InboxItem } from '../inbox'
import type { AfterLimit } from './after_limit'
import type { Background } from './background'
import type { LeftRunning } from './left_running'
import { since, type Run } from './run'
import { detectStall } from './screen_text'
import type { Sessions } from './sessions'
import { Stall } from './types'

/** Recent output searched for one error over and over. */
const RECENT_LINES = 40

/** The rules only the clock triggers: agents that are stuck, idle ones that go to sleep, usage limits that reset. */
export class TimeRules {
  constructor(
    private readonly sessions: Sessions,
    private readonly background: Background,
    private readonly left: LeftRunning,
    private readonly afterLimit: AfterLimit
  ) {}

  apply(): void {
    for (const run of this.sessions.runs.values()) {
      this.checkStall(run)
      if (this.sleeps(run)) void this.background.sleepUnlessWorking(run, () => this.sleeps(run))
      this.afterLimit.apply(run)
    }
    this.background.apply()
    this.left.apply()
  }

  /** Mark a working run that makes no progress, and tell the user once. Waiting for somebody is no stall. */
  private checkStall(run: Run): void {
    const { sessions } = this
    const { info, proc } = run
    let stalled: Stall | null = null
    if (info.state === 'working') stalled = detectStall(proc.link ? [] : (proc.term?.lines() ?? run.log).slice(-RECENT_LINES), silentFor(run))
    if (stalled === info.stalled) return
    if (stalled !== null && info.stalled === null) {
      sessions.toInbox(run, InboxItem.new_('error', run.label, tf('stall.title', { title: info.title }), t(Stall.key(stalled))))
    }
    info.stalled = stalled
    sessions.show(run)
  }

  /** An agent at rest, out of sight and with nothing to do or left running, for the minutes the user set. */
  private sleeps(run: Run): boolean {
    const { sessions } = this
    const { info, proc } = run
    const minutes = sessions.config.hibernate_after_mins
    if (minutes === 0 || info.state !== 'idle' || info.background.length > 0 || !proc.ready || proc.asksUser || proc.typing || run.changing) return false
    if (since(proc.state_since) < minutes * 60_000 || sessions.on_screen.has(run.id) || run.chat.queued().length > 0) return false
    return !sessions.children(run).some((child) => child.live) && sessions.resumable(run)
  }
}

/**
 * How long nothing came from an agent at work. Its record tells one that waits for a tool, which may take as long as it likes, from one
 * that waits for the model: a spinner turns in both. Without such a record its screen has to do.
 */
function silentFor(run: Run): number {
  const { proc, logged_at } = run
  const { term, link, heard_at, state_since } = proc
  if (link) return run.chat.runsTool() ? 0 : Math.min(link.quietFor(), since(state_since))
  if (!term) return since(Math.max(logged_at, state_since))
  if (!run.abilities.tells_waits || heard_at === null) return term.quietFor() ?? term.age()
  return run.chat.runsTool() ? 0 : since(Math.max(heard_at, state_since))
}
