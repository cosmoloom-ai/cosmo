import fs from 'node:fs'
import * as bus from '../../bus'
import { logWarn, type Store } from '../../store'
import { reason } from '../../util/paths'
import type { Session } from './session'
import { flag, integer, required, text, tool } from './tool'

/** Questions and messages: they go over the message bus, as `cosmo ask` and `cosmo send` do. */

export const TALK_TOOLS = [
  tool({
    name: 'ask_user',
    description:
      'Ask the user a question in Cosmo (a card in your chat and in the Inbox), and wait for the answer. When none comes in time, Cosmo delivers it to you as a new message later.',
    params: {
      question: required(text('the question')),
      approval: flag('an Approve / Deny request instead of a free answer'),
      wait_seconds: integer('how long to wait for the answer (default 45, 0: do not wait, at most 600)'),
    },
    read_only: false,
    in_plan: true,
    run: (args, session, signal) => ask(session, args.question, args.approval, Math.min(args.wait_seconds ?? 45, 600), signal),
  }),
  tool({
    name: 'send_message',
    description:
      'Send a message to another agent or to the user through Cosmo: a role, a run id, `user`, or a group (@all, @idle, @claude, @codex, @worktree:<branch>).',
    params: { to: required(text('recipient')), text: required(text('message')) },
    read_only: false,
    in_plan: true,
    run(args, session) {
      const message = { ...bus.Envelope.new_('send', session.role, args.text), from_run: session.run, to: args.to }
      bus.post(session.writable(), message)
      return { sent: message.id }
    },
  }),
]

/**
 * Post the question, then wait for its answer in this run's mailbox. Only the answer is taken from it: other messages that arrive
 * meanwhile stay unread, for Cosmo to deliver to the session as new messages. Once `signal` aborts the mailbox is no longer read: a
 * late answer stays there too.
 */
async function ask(session: Session, body: string, approval: boolean, waitSeconds: number, signal: AbortSignal): Promise<string> {
  const store = session.writable()
  const { run, role } = session
  const question = { ...bus.Envelope.new_('ask', role, body), from_run: run, to: 'user', approval }
  bus.post(store, question)
  if (run === null || waitSeconds === 0) return 'Asked the user. The answer arrives as a new message in this session.'
  // Cosmo shows the session as waiting for the user meanwhile. Only a hint: failing to give it must not lose an answer already taken.
  const tell = (status: string) => {
    try {
      bus.post(store, { ...bus.Envelope.new_('status', role, status), from_run: run })
    } catch (e) {
      logWarn(`the session's state is not shown: ${reason(e)}`)
    }
  }
  tell(`waiting ${waitSeconds}`)
  try {
    const reply = await replyTo(question.id, run, store, AbortSignal.any([signal, AbortSignal.timeout(waitSeconds * 1000)]))
    if (reply) return bus.Envelope.render(reply)
    if (signal.aborted) return 'Cancelled.'
    return 'No answer yet. Continue with what you can, or end your turn: Cosmo delivers the answer to you as a new message.'
  } finally {
    tell('working')
  }
}

/** File watching can miss a change (network drives): look this often anyway. */
const LOOK_AGAIN_MS = 5000

/** The answer to question `id` as soon as it is in the mailbox; `null` once `signal` aborts. */
async function replyTo(id: string, run: string, store: Store, signal: AbortSignal): Promise<bus.Envelope | null> {
  let wake = () => {}
  let changed = true
  const notice = () => {
    changed = true
    wake()
  }
  const watcher = fs.watch(store.busDir(), notice).on('error', () => {})
  const timer = setInterval(notice, LOOK_AGAIN_MS)
  signal.addEventListener('abort', notice)
  try {
    while (!signal.aborted) {
      if (!changed) await new Promise<void>((resolve) => (wake = resolve))
      changed = false
      const reply = !signal.aborted && bus.hasUnread(store, run) ? bus.takeReply(store, run, id) : null
      if (reply) return reply
    }
    return null
  } finally {
    watcher.close()
    clearInterval(timer)
    signal.removeEventListener('abort', notice)
  }
}
