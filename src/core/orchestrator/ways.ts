import { writeFileSync } from 'node:fs'
import type { ProviderSettings } from '../config'
import { t, tf } from '../i18n'
import { AgentKind, type Connection } from '../providers'
import { localTag } from '../providers/launch'
import * as remote from '../remote'
import { carriedMessage, carryText } from '../session/fork'
import type { Launcher } from './launch'
import type { Permissions } from './permissions'
import { carryFile } from './records'
import type { NextStart, Run } from './run'
import type { Sessions } from './sessions'
import { turnsOf } from './turns'

/** How much of a conversation goes along where the agent cannot go on with it itself. */
const CARRIED_CHARS = 60_000

/** How Cosmo is to be connected to the agent of `run` at its next start; null: it runs in its terminal. */
export function connectionOf(run: Run, settings: ProviderSettings, model: string): Connection | null {
  const { connection, only_connected, name } = AgentKind.spec(run.spec.seat.agent)
  if (only_connected && remote.placeOf(run.info.cwd) !== null) throw new Error(tf('link.not_there', { agent: name }))
  if (only_connected) return connection
  if (!connection || run.once_in_terminal || (run.in_terminal ?? settings.in_terminal)) return null
  // On another machine, or with a local model, only the agent's own command line leads there.
  if (remote.placeOf(run.info.cwd) !== null || localTag(settings.kind, model) !== null) return null
  // Arguments of the user's are for the command that runs in the terminal; only Claude's is the same.
  if (connection.protocol !== 'claude' && settings.extra_args.length + run.extra_args.length > 0) return null
  // What it began in its terminal it may not know here.
  const resumes = run.next.kind === 'resume'
  return resumes && run.way === 'terminal' && !connection.same_sessions ? null : connection
}

/** The start `next` for an agent that does not know in its terminal what it was told while connected: a new conversation that points at the old. */
export function carriedOver({ ws }: Sessions, run: Run, next: NextStart): NextStart {
  if (next.kind !== 'resume' || run.way !== 'connected' || AgentKind.spec(run.info.agent).connection?.same_sessions) return next
  const file = carryFile(ws.store, run.id)
  writeFileSync(file, carryText(run.info.title, turnsOf(run.chat.entries()), CARRIED_CHARS))
  run.carries = next.text === ''
  return { kind: 'restart', text: run.carries ? '' : carriedMessage(file, next.text) }
}

/** The terminal stands at a question that only it can take the answer to, as whether the folder is trusted, and no turn waits for that. */
function asksBeforeATurn({ proc, info }: Run): boolean {
  if (!proc.term) return false
  if (!proc.ready) return true
  // Whoever reads its record hears of turns.
  return info.state === 'waiting' && proc.reader !== null && proc.in_turn !== true && proc.asks.size === 0 && !proc.requests.some(({ held }) => held)
}

/** An agent goes on in its terminal, or connected, instead. */
export class Ways {
  constructor(
    private readonly sessions: Sessions,
    private readonly launcher: Launcher,
    private readonly permissions: Permissions
  ) {}

  /** Cosmo could not be connected to the agent: it starts in its terminal, with the same message. The next start tries again. */
  fallBack(run: Run, reason: string, signIn: boolean): void {
    const { proc, info } = run
    const { name: agent, only_connected } = AgentKind.spec(info.agent)
    if (only_connected) {
      proc.kill()
      this.sessions.log(run, `✕ ${signIn ? tf('link.sign_in_first', { agent }) : tf('link.no_way', { agent, reason })}`)
      return this.launcher.onFailed(run, proc)
    }
    run.once_in_terminal = true
    run.shown_in = proc.first_seq
    proc.kill()
    this.sessions.log(run, `⚠ ${agent}: ${reason}`)
    this.sessions.note(run, signIn ? tf('link.sign_in', { agent }) : tf('link.fell_back', { agent, reason }))
    this.launcher.relaunch(run, proc.began)
  }

  /** The user wants to go on in the agent's terminal, or out of it. */
  switchTo(run: Run, inTerminal: boolean): void {
    const { sessions } = this
    const { info, proc } = run
    if (!info.can.switch) throw new Error(tf('link.one_way', { agent: AgentKind.label(info.agent) }))
    const isAsking = asksBeforeATurn(run)
    if (run.live && !isAsking && (run.busy || proc.asksUser || (proc.link && !proc.ready))) throw new Error(t('link.switch_busy'))
    run.in_terminal = inTerminal
    if (run.live) {
      const { session } = info
      let next: NextStart = session !== null && sessions.resumable(run) ? { kind: 'resume', session, text: '' } : { kind: 'restart', text: '' }
      if (isAsking && proc.opens_turn && !proc.had_turn) {
        // It has not taken its first message yet.
        next = proc.began
        run.shown_in = proc.first_seq
      }
      proc.kill()
      this.permissions.expire(run)
      sessions.note(run, tf(inTerminal ? 'link.to_terminal' : 'link.to_connected', { agent: AgentKind.label(info.agent) }))
      this.launcher.relaunch(run, next)
    }
    sessions.touch(run)
  }
}
