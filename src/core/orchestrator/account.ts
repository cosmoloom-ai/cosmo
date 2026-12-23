import fsp from 'node:fs/promises'
import * as accounts from '../accounts'
import { Accounts, DEFAULT_COOLDOWN_SECS, Provider } from '../accounts'
import { t, tf } from '../i18n'
import { now } from '../model'
import { CONTINUE_MESSAGE } from '../session/limits'
import type { UsageLimit } from '../session/limit_text'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Launcher } from './launch'
import { recordOf, type Run } from './run'
import type { Sessions } from './sessions'

/** The saved account a session's agent runs under, and moving a conversation from one to another. */
export class RunAccounts {
  constructor(
    private readonly sessions: Sessions,
    private readonly launcher: Launcher
  ) {}

  /** The user picks another account (null: the system's): the agent resumes its conversation there. Not in the middle of a turn. */
  async switchTo(run: Run, account: string | null): Promise<void> {
    const provider = Provider.of(run.info.agent)
    if (!provider) throw new Error(t('accounts.none'))
    if (account !== null && Accounts.get(accounts.get(), account)?.provider !== provider) throw new Error(t('accounts.gone'))
    if (run.account === account) return
    if (run.info.state !== 'queued' && run.busy) throw new Error(t('accounts.switch_busy'))
    run.account_chosen = true
    const { sessions } = this
    if (run.info.state !== 'queued' && (run.live || sessions.resumable(run))) return this.move(run, provider, account, false)
    // There is nothing to take along: its next start uses it.
    run.account = account
    sessions.openQueue(run)
    sessions.touch(run)
  }

  /**
   * A session stopped on a usage limit. With automatic switching on, its account rests until the reset, the next one that does not rest
   * becomes the active one, and the session goes on with that. Returns whether it does.
   */
  async afterLimit(run: Run, { resets_at }: UsageLimit): Promise<boolean> {
    const provider = Provider.of(run.info.agent)
    if (!provider || !accounts.get().auto_switch) return false
    const at = now()
    const until = resets_at !== null && resets_at > at ? resets_at : at + DEFAULT_COOLDOWN_SECS
    try {
      const next = accounts.update((all) => {
        Accounts.coolDown(all, provider, run.account, until, at)
        const lane = Accounts.nextLane(all, provider, run.account, at)
        if (lane) Accounts.setActive(all, provider, lane.account)
        return lane
      })
      if (!next) return false
      await this.move(run, provider, next.account, true)
      return true
    } catch (e) {
      logWarn(`switching the account of session ${run.id}: ${reason(e)}`)
      return false
    }
  }

  /** Take the conversation to another account's folder and start the agent there; `goOn`: with the message to continue. */
  private async move(run: Run, provider: Provider, account: string | null, goOn: boolean): Promise<void> {
    if (run.changing) return
    run.changing = true
    try {
      const { sessions } = this
      const [from, to] = [accounts.homeFor(provider, run.account), accounts.homeFor(provider, account)]
      const file = provider === 'antigravity' ? null : await recordOf(run, from)
      // Accounts share their conversations; this copies one that the old account kept to itself.
      const there = file === null ? null : await accounts.carryConversation(file, from, to)
      const size = there === null ? 0 : (await fsp.stat(there)).size
      if (!sessions.runs.has(run.id)) return
      const { proc, info } = run
      proc.kill()
      proc.detach()
      if (there !== null) {
        const before = run.source[0]
        run.source = [there, file === before ? run.source[1] : size]
        sessions.claim(run, before)
      }
      run.account = account
      sessions.openQueue(run)
      const label = Accounts.get(accounts.get(), account)?.label ?? t('accounts.system_default')
      sessions.note(run, tf(goOn ? 'accounts.switched' : 'accounts.moved', { account: label }))
      const { session } = info
      if (session !== null && sessions.resumable(run)) {
        const text = goOn ? CONTINUE_MESSAGE : ''
        run.shown_in = null
        this.launcher.relaunch(run, { kind: 'resume', session, text })
      } else {
        sessions.setState(run, 'stopped')
      }
      sessions.touch(run)
    } finally {
      run.changing = false
    }
  }
}
