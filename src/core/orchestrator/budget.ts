import * as accounts from '../accounts'
import { locale, tf } from '../i18n'
import { type Spent, usageIn } from '../session/usage_ledger'
import { Tokens } from '../session/stats'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Lifecycle } from './lifecycle'
import type { Mail } from './mail'
import { recordOf, type Run, since } from './run'
import type { Sessions } from './sessions'

/** The records are read this often for sessions with a limit. */
const EVERY_MS = 4000
/** From this share of its limit on an agent is told to come to an end: one that is cut off has no answer. */
const NEARLY = 0.8

/**
 * What a session's conversation used so far, its subagents and, for a fork, what it was forked from included; null when there is no record
 * of it that Cosmo can read.
 */
export async function spentBy(run: Run): Promise<Spent | null> {
  const { chat_source } = run.info
  const kind = chat_source === 'codex_rollout' ? 'codex' : chat_source === 'claude_transcript' ? 'claude' : null
  const file = kind && (await recordOf(run, accounts.homeFor(kind, run.account)))
  return kind && file ? usageIn(file, kind) : null
}

/** `250k`, `1.5M`: as an agent reads it, or in the user's language. */
export const amount = (tokens: number, language = 'en'): string => new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(tokens)

/** In a turn, or its agent's own helpers are at work. */
const isSpending = ({ info, ownHelpers }: Run): boolean => info.state === 'working' || (info.state === 'waiting_on_agent' && ownHelpers.length > 0)

/** Holds helpers to the tokens they may use. Without a limit nothing is read here. */
export class Budgets {
  private readonly looked = new WeakMap<Run, number>()
  private readonly warned = new WeakMap<Run, number>()
  /** Those over their limit that were writing their answer: the tools they had used by then, and all their tokens. */
  private readonly answering = new WeakMap<Run, { tools: number; total: number }>()

  constructor(
    private readonly sessions: Sessions,
    private readonly lifecycle: Lifecycle,
    private readonly mail: Mail
  ) {}

  /** Call it about once a second. */
  apply(): void {
    for (const run of this.sessions.live()) {
      if (run.spec.max_tokens === 0) continue
      if (!isSpending(run)) {
        this.answered(run)
        continue
      }
      if (since(this.looked.get(run) ?? -Infinity) < EVERY_MS) continue
      this.looked.set(run, performance.now())
      void this.look(run).catch((e: unknown) => logWarn(`the tokens of session ${run.id}: ${reason(e)}`))
    }
  }

  /** One that came to its end over its limit gets as many again for what it is asked next. */
  private answered(run: Run): void {
    const over = this.answering.get(run)
    if (!over) return
    this.answering.delete(run)
    run.counted_from = over.total
    this.sessions.save(run)
  }

  /** Whether it only writes since it is over its limit: to cut that off would save little, and lose its answer. */
  private isAnswering(run: Run, total: number): boolean {
    if (run.ownHelpers.length > 0) return false
    const entries = run.chat.entries()
    const tools = entries.filter(({ item }) => item.type === 'tool_call').length
    const over = this.answering.get(run)
    if (over ? tools > over.tools : ['tool_call', 'diff'].includes(entries.at(-1)?.item.type ?? '')) return false
    this.answering.set(run, { tools: over?.tools ?? tools, total })
    return true
  }

  private async look(run: Run): Promise<void> {
    const { sessions } = this
    // It was given more to do: that gets as many again.
    if (run.stopped_at !== null && !run.proc.interrupted) {
      run.counted_from = run.stopped_at
      run.stopped_at = null
      sessions.save(run)
    }
    const spent = await spentBy(run)
    if (spent === null || sessions.closed || !isSpending(run)) return
    const most = run.spec.max_tokens
    const total = Tokens.total(spent.tokens)
    const used = total - run.counted_from
    if (used < most * NEARLY) return
    if (this.warned.get(run) !== run.counted_from && run.abilities.steers && run.takesMessage) {
      this.warned.set(run, run.counted_from)
      this.mail.compose(run, `You have used ${amount(used)} of the ${amount(most)} tokens there are for this part. Finish what you have begun, start nothing new, and answer with what is done and what is open. If you were just writing that answer, end it and do not write it again.`, true)
      return
    }
    if (used >= most && !this.isAnswering(run, total)) {
      this.answering.delete(run)
      if (run.stopped_at === null) sessions.note(run, tf('chat.over_tokens', { n: amount(most, locale()) }))
      run.stopped_at = total
      sessions.save(run)
      return this.lifecycle.interrupt(run)
    }
  }
}
