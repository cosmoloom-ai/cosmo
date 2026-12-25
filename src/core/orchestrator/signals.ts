import { Envelope } from '../bus'
import { t, tf } from '../i18n'
import type { Left, Signal } from '../session'
import { clock } from '../session/limits'
import type { UsageLimit } from '../session/limit_text'
import type { RunAccounts } from './account'
import type { Permissions } from './permissions'
import { type Run, validSessionId } from './run'
import type { Sessions } from './sessions'
import type { Ways } from './ways'

const NOTHING: Left = { helpers: [], commands: [] }

/** Acts on what an agent's own records and hooks say. */
export class Signals {
  constructor(
    private readonly sessions: Sessions,
    private readonly permissions: Permissions,
    private readonly accounts: RunAccounts,
    private readonly ways: Ways
  ) {}

  take(run: Run, signal: Signal): void {
    const { sessions, permissions } = this
    const { proc, info } = run
    if (signal.kind === 'session_id') {
      if (!validSessionId(signal.value)) return
      info.session = signal.value
      return sessions.touch(run)
    }
    if (signal.kind === 'turn_used') return sessions.records.used(run, signal)
    // Read after the run ended: it changes nothing any more.
    if (signal.kind === 'source_path' || !run.live) return
    if (signal.kind === 'no_link') return this.ways.fallBack(run, signal.reason, signal.sign_in)
    // The agent writes records only once it is past its start-up screens.
    sessions.ready(run)
    switch (signal.kind) {
      case 'ready':
        return this.hooksWork(run)
      case 'permission_asked':
        proc.hooks_active = true
        return permissions.ask(run, signal.request, signal.tool, signal.detail, signal.held)
      case 'permission_taken':
        return permissions.taken(run, signal.request, signal.allow)
      case 'permission_dropped':
        return permissions.dropped(run, signal.request)
      case 'commands':
        run.offered = signal.items
        run.commands = new Set(signal.items.map(({ name }) => name))
        return
      case 'question_asked':
        return permissions.asks(run, signal.request, signal.text, signal.options)
      case 'permission_released':
        return permissions.released(run, signal.request)
      case 'tool_finished':
        proc.hooks_active = true
        return permissions.toolRan(run, signal.tool, signal.detail)
      case 'left_done':
        // How a command of the user's own session ended is the user's to ask. An answer that somebody waits for has to say it.
        if (signal.what === 'helpers' || run.owes) sessions.deliver(run, Envelope.new_('done', 'Cosmo', signal.text))
        return
      case 'usage_limit':
        return void this.limited(run, signal.value)
      case 'interrupted':
        this.turnOver(run)
        proc.in_turn = null
        return
      case 'turn_started':
      case 'turn_ended':
      case 'turn_failed':
        this.hooksWork(run)
        return this.turn(run, signal)
    }
  }

  private hooksWork(run: Run): void {
    if (run.abilities.hooks) run.proc.hooks_active = true
  }

  private turn(run: Run, signal: Signal & { kind: 'turn_started' | 'turn_ended' | 'turn_failed' }): void {
    const { sessions } = this
    const { proc, chat } = run
    if (signal.kind === 'turn_started') {
      proc.in_turn = true
      proc.turn_at = performance.now()
      proc.lets_go = false
      proc.left = NOTHING
      proc.had_turn = true
      proc.sent_at = null
      this.settle(run)
      if (signal.text !== undefined) chat.accepted(signal.text)
      if (!proc.interrupted) sessions.openQueue(run)
      return
    }
    this.turnOver(run)
    proc.in_turn = false
    if (signal.kind === 'turn_ended') proc.left = signal.left ?? NOTHING
    if (signal.kind !== 'turn_failed') return
    chat.failed(signal.value)
    // Queued messages wait instead of going into the same failure.
    chat.setQueuePaused(true)
  }

  private turnOver(run: Run): void {
    const { proc, chat } = run
    proc.sent_at = null
    // A turn that ended is not inside `cosmo wait` any more.
    proc.wait_until = null
    proc.stop_asked = null
    this.settle(run)
    chat.finishRunningTools()
  }

  /** The agent moved on. A connected one says of each question itself when it does not wait any more. */
  private settle(run: Run): void {
    if (!run.proc.link) this.permissions.settleAll(run)
  }

  /** The agent stopped on a usage limit: it goes on with another account, or once the limit resets. Until then nothing more goes to it. */
  private async limited(run: Run, { resets_at, window }: UsageLimit): Promise<void> {
    const { sessions } = this
    // Told twice of the same one.
    if (run.limit && run.limit.resets_at === resets_at) return
    const limit = (run.limit = { resets_at })
    run.chat.setQueuePaused(true)
    sessions.touch(run)
    if ((await this.accounts.afterLimit(run, { resets_at, window })) || run.limit !== limit) return
    run.info.limit_reset = sessions.config.auto_continue_after_limit ? resets_at : null
    // The text with the time says that the session goes on by itself then.
    sessions.note(run, run.info.limit_reset === null ? t('chat.limit_reached') : tf('chat.limit_resets', { time: clock(run.info.limit_reset) }))
    sessions.touch(run)
  }
}
