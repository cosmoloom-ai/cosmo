import * as bus from '../bus'
import { t, tf } from '../i18n'
import { AgentKind } from '../providers'
import { carriedMessage } from '../session/fork'
import { batchSize } from './commands'
import type { Launcher } from './launch'
import { carryFile } from './records'
import type { Run } from './run'
import type { Sessions } from './sessions'
import { howToWork, WORKS_ALONE } from './teamwork'

/** Messages on their way to agents: typed in, held in the chat's queue until the agent can take them, or what an ended session goes on with. */
export class Mail {
  constructor(
    private readonly sessions: Sessions,
    private readonly launcher: Launcher
  ) {}

  /**
   * The user's `text` for a session: typed when its agent can take it, held while it cannot, or would fail on a usage limit; an ended
   * session goes on with it. At rest it goes with what still waits, behind it.
   */
  send(run: Run, text: string): void {
    const words = checked(text)
    if (run.changing || run.limit !== null) run.chat.queue(words)
    else if (!run.live) this.goOn(run, words)
    else if (!run.busy && run.chat.queued().length > 0 && !run.chat.queuePaused()) {
      run.chat.queue(words)
      this.handOver(run)
    } else if (run.takesMessage && !(run.busy && run.isCommand(words))) this.type(run, words)
    else run.chat.queue(words)
  }

  /** Before what waits: the agent takes up the work that a limit cut off, and the rest follows when that is done. */
  sendAhead(run: Run, text: string): void {
    if (run.live && run.takesMessage) this.type(run, text)
    else this.send(run, text)
  }

  /** A message from the chat's composer: while the agent works or waits for the user it is queued, unless it is to `steer` the turn. */
  compose(run: Run, text: string, steer: boolean): void {
    const words = checked(text)
    if (inTurn(run) && !(steer && run.abilities.steers)) run.chat.queue(words)
    else this.send(run, words)
  }

  /** Send queued message `id` now. One that was sent meanwhile is left alone; one the agent cannot take yet keeps its place. */
  steerQueued(run: Run, id: number): void {
    const message = run.chat.queued().find((q) => q.id === id)
    if (!message) return
    if (inTurn(run) && run.isCommand(message.text)) throw new Error(t('chat.command_waits'))
    if (inTurn(run) && !run.abilities.steers) throw new Error(tf('chat.cannot_steer', { agent: AgentKind.label(run.info.agent) }))
    if (run.live && !run.takesMessage) throw new Error(t('chat.not_ready'))
    if (!run.live) this.requireFolder(run)
    run.chat.removeQueued(id)
    if (run.live) this.type(run, message.text)
    else this.start(run, message.text)
  }

  /** Send a message again that the agent never showed it took. One that it did take meanwhile is left alone. */
  sendAgain(run: Run, seq: number): void {
    if (!run.live) this.requireFolder(run)
    const text = run.chat.takeUnconfirmed(seq)
    if (text !== null) this.send(run, text)
  }

  /** The user lets a held queue go on. */
  resumeQueue(run: Run): void {
    this.sessions.openQueue(run)
    if (run.live) this.sessions.wake(run)
    else if (run.chat.queued().length > 0) this.goOn(run)
  }

  /** `text` for those of `ids` that still run. One that works, or asks something, gets it when its turn is over: it must not answer a question. */
  broadcast(ids: readonly string[], text: string): number {
    checked(text)
    // An ended one would start again.
    const targets = [...this.sessions.live()].filter(({ id }) => ids.includes(id))
    if (targets.length === 0) throw new Error(t('session.none_running'))
    return this.toEach(targets, (run) => this.compose(run, text, false))
  }

  /** One that cannot get it does not keep it from the others. */
  private toEach(runs: Run[], send: (run: Run) => void): number {
    let failure: unknown
    let sent = 0
    for (const run of runs) {
      try {
        send(run)
        sent++
      } catch (e) {
        failure = e
      }
    }
    if (sent === 0) throw failure
    return sent
  }

  /** An ended session goes on with what is queued and `words`: as one prompt, up to the first command. */
  goOn(run: Run, ...words: string[]): void {
    this.requireFolder(run)
    for (const text of words) run.chat.queue(text)
    this.start(run, run.chat.takeQueued(nextBatch(run)).join('\n\n'))
  }

  /** Its agent resumes the conversation with `text`, or starts a new one in the same folder when there is none to resume. */
  private start(run: Run, text: string): void {
    const { sessions } = this
    const { chat, info } = run
    const session = sessions.resumable(run) ? info.session : null
    const again = run.ever_ready ? t('chat.new_conversation') : tf('chat.started_again', { agent: AgentKind.label(info.agent) })
    sessions.note(run, session === null ? again : t('chat.resumed'))
    if (run.limit === null) chat.setQueuePaused(false)
    run.shown_in = chat.push({ type: 'user_message', text })
    // A new conversation knows nothing of what was told in the last one.
    if (session === null) run.told_how = ''
    const message = this.withUnseen(run, text)
    this.launcher.relaunch(run, session === null ? { kind: 'restart', text: message } : { kind: 'resume', session, text: message })
  }

  /** Throws, and says it in the chat, when the agent cannot start in the session's folder. */
  requireFolder(run: Run): void {
    const why = this.sessions.cannotStart(run)
    if (why === null) return
    this.sessions.note(run, why)
    this.sessions.log(run, `✕ ${why}`)
    throw new Error(why)
  }

  /**
   * Give an agent at rest what waits for it, as one new prompt: the queue up to the next command (unless it is held) and its mailbox.
   * A command goes alone. On a usage limit all of it waits.
   */
  handOver(run: Run): void {
    const { chat } = run
    const { store } = this.sessions.ws
    if (!run.takesMessage || run.limit !== null) return
    const count = chat.queuePaused() ? 0 : nextBatch(run)
    if (count === 0 && !bus.hasUnread(store, run.id)) return
    const words = chat.takeQueued(count).join('\n\n')
    if (run.isCommand(words)) return this.type(run, words)
    const mail = bus.takeMailbox(store, run.id)
    if (mail.length === 0) return words ? this.type(run, words) : undefined
    let seq = words ? chat.push({ type: 'user_message', text: words }) : null
    // The user's answer is in the chat since it was given.
    for (const { kind, from, body } of mail) {
      if (kind === 'reply') continue
      const shown = chat.push({ type: 'message', from, text: body.trim() })
      seq ??= shown
    }
    const typed = [...(words ? [this.withUnseen(run, words)] : []), ...mail.map(bus.Envelope.render)].join('\n\n')
    this.typeNow(run, typed, seq)
  }

  private type(run: Run, words: string): void {
    const seq = run.chat.push({ type: 'user_message', text: words })
    if (run.limit === null) run.chat.setQueuePaused(false)
    this.typeNow(run, this.withUnseen(run, words), seq)
  }

  /**
   * A message with what the agent has to know besides, each thing once: how to divide work, when the user chose or changed a team, and
   * where the earlier conversation is, for a fork whose agent cannot fork.
   */
  private withUnseen(run: Run, words: string): string {
    if (run.isCommand(words)) return words
    const how = howToWork(this.sessions.config, run)
    const news = how === run.told_how ? '' : how || WORKS_ALONE
    run.told_how = how
    const message = news ? `${words}\n\n${news}` : words
    if (!run.carries) return message
    run.carries = false
    return carriedMessage(carryFile(this.sessions.ws.store, run.id), message)
  }

  /** Give a connected agent the message it was started with. */
  sendFirst(run: Run): void {
    const { proc } = run
    const text = proc.first_text!
    proc.first_text = null
    this.typeNow(run, text, proc.first_seq)
  }

  /** `seq`: the chat entry that shows it. */
  private typeNow(run: Run, typed: string, seq: number | null): void {
    const { proc } = run
    run.expectEcho(typed, seq)
    if (proc.link) proc.link.send(typed)
    else proc.running?.sendPrompt(typed)
    proc.sent_at = performance.now()
    // No hook and no record tells of a command's end: the screen does.
    if (!proc.link && run.isCommand(typed)) proc.in_turn = null
    if (!proc.asksUser && proc.wait_until === null) this.sessions.setState(run, 'working')
    this.sessions.wake(run)
  }
}

/** The agent works or waits for the user: what it gets now goes into the running turn. */
const inTurn = ({ info }: Run): boolean => info.state === 'working' || info.state === 'waiting'

const nextBatch = (run: Run): number => batchSize(run.chat.queued().map((q) => q.text), run.isCommand)

function checked(text: string): string {
  const words = text.trim()
  if (!words) throw new Error(t('session.empty_message'))
  return words
}
