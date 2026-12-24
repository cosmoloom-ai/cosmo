import * as bus from '../bus'
import { isTrusted } from '../config/workspace_trust'
import { now } from '../model'
import { CONTINUE_MESSAGE, MAX_OVERDUE_SECS } from '../session/limits'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Mail } from './mail'
import { since, type Run } from './run'
import type { Sessions } from './sessions'

/** The clocks of the provider and of this computer differ: a reset counts this much later. */
const AFTER_RESET_SECS = 30
/** A session that worked for so long after a reset has shown that the account works again. */
const WORKS_AFTER_MS = 120_000

/** The session each account goes on with first, in all workspaces. */
const leads = new Map<string, { sessions: Sessions; run: Run; at: number }>()

const isOver = (resets_at: number | null): boolean => resets_at !== null && now() >= resets_at + AFTER_RESET_SECS

/**
 * What happens when a usage limit resets: what was held goes to the agent, and a session that is to go on by itself is told so. Of the
 * sessions of one account one goes first, as it may run into the limit again; the next follows when that one's turn went well.
 */
export class AfterLimit {
  constructor(
    private readonly sessions: Sessions,
    private readonly mail: Mail
  ) {}

  apply(run: Run): void {
    const { sessions } = this
    const { limit, info } = run
    if (limit === null || !isOver(limit.resets_at)) return
    if (now() - limit.resets_at! > MAX_OVERDUE_SECS) {
      // So long after, the user decides: the queue stays held.
      run.limit = null
      info.limit_reset = null
      return sessions.touch(run)
    }
    const goesOn = info.limit_reset !== null
    // It starts an agent that a file in the workspace names.
    if (goesOn && !run.live && run.restored && !isTrusted(sessions.ws.root)) return
    const speaks = goesOn || (run.live && (run.chat.queued().length > 0 || bus.hasUnread(sessions.ws.store, run.id)))
    if (speaks && !this.takesLead(run)) return
    sessions.openQueue(run)
    if (!goesOn) return sessions.wake(run)
    try {
      this.mail.sendAhead(run, CONTINUE_MESSAGE)
    } catch (e) {
      logWarn(`continuing session ${run.id}: ${reason(e)}`)
    }
  }

  private takesLead(run: Run): boolean {
    const account = `${run.info.agent} ${run.account ?? ''}`
    const lead = leads.get(account)
    if (lead && lead.run !== run && !lead.sessions.closed) {
      const limit = lead.run.limit
      const undecided = limit ? limit.resets_at !== null && !isOver(limit.resets_at) : lead.run.busy && since(lead.at) < WORKS_AFTER_MS
      if (undecided) return false
    }
    leads.set(account, { sessions: this.sessions, run, at: performance.now() })
    return true
  }
}
