import * as bus from '../core/bus'
import { secondsFrom, type Context, type Words } from './context'
import { Exit } from './exit'
import { waitFor } from './wait'

/** Puts a message on the bus; the answer is its id. */
function post(c: Context, kind: bus.Kind, body: string, more: Partial<Pick<bus.Envelope, 'to' | 'approval' | 'failed'>> = {}): string {
  if (!body.trim() && kind !== 'status') throw new Error('message is empty')
  // Elsewhere the message would make a `.cosmo` folder that no Cosmo reads.
  if (process.env.COSMO_WORKSPACE === undefined && !c.inWorkspace()) {
    throw new Error('not in a Cosmo workspace: no .cosmo folder here or above, and COSMO_WORKSPACE is not set')
  }
  const message = { ...bus.Envelope.new_(kind, c.role, body), from_run: c.run, ...more }
  bus.post(c.store, message)
  return message.id
}

const text = (words: string[]): string => words.join(' ')

export function send(c: Context, { words: [to, ...message] }: Words): void {
  post(c, 'send', text(message), { to })
}

export function spawn(c: Context, { words: [to, ...task] }: Words): void {
  post(c, 'spawn', text(task), { to })
  c.say(`Started ${to}. Its report will arrive here; use \`cosmo wait\`.`)
}

export function done(c: Context, { words, failed }: Words & { failed: boolean }): void {
  post(c, 'done', text(words), { failed })
}

export function status(c: Context, { words }: Words): void {
  post(c, 'status', text(words))
}

export async function ask(c: Context, a: Words & { approval: boolean; wait: boolean; timeout: number | null }): Promise<void> {
  const id = post(c, 'ask', text(a.words), { to: 'user', approval: a.approval })
  if (a.wait) await receive(c, a.timeout ?? defaultWait(), id)
  else c.say('Asked the user. Use `cosmo wait` to receive the answer.')
}

export const wait = (c: Context, a: { timeout: number | null }): Promise<void> => receive(c, a.timeout ?? defaultWait(), null)

export function inbox(c: Context): void {
  const messages = bus.takeMailbox(c.store, session(c))
  if (messages.length === 0) c.say('No new messages.')
  for (const message of messages) c.say(bus.Envelope.render(message))
}

/**
 * Prints what comes for this session: the answer to `question` alone (other messages stay unread, for Cosmo to deliver), or
 * without one every message. Ends with that, or when the time is up.
 */
async function receive(c: Context, seconds: number, question: string | null): Promise<void> {
  const run = session(c)
  // The number lets Cosmo tell a wait that was killed (it never posts `working`) from a long one.
  tell(c, `waiting ${seconds}`)
  const caller = process.ppid
  const messages = await waitFor(c.store.busDir(), seconds * 1000, () => {
    // The agent's shell was stopped and left this running: nobody would read a message taken now.
    if (process.ppid !== caller) throw new Exit(1)
    const found = question === null ? bus.takeMailbox(c.store, run) : [bus.takeReply(c.store, run, question)].filter((m) => m !== null)
    return found.length ? found : null
  })
  tell(c, 'working')
  if (messages) {
    for (const message of messages) c.say(bus.Envelope.render(message))
    return
  }
  const again = question === null ? '`cosmo wait` again' : '`cosmo wait`'
  c.say(
    `<cosmo from="cosmo" kind="timeout">No message yet. Run ${again} to keep waiting, continue with what you can, ` +
      'or end your turn: Cosmo delivers the answer to you as a new message.</cosmo>'
  )
}

/** A status that may fail: waiting works without it. */
function tell(c: Context, state: string): void {
  try {
    post(c, 'status', state)
  } catch {
    // Outside a workspace nobody shows it.
  }
}

function session(c: Context): string {
  if (c.run === null) throw new Error('COSMO_RUN_ID is not set')
  return c.run
}

/** Cosmo sets it per agent, below the time limit of the agent's shell tool. */
const defaultWait = (): number => secondsFrom('COSMO_WAIT_SECS', 60)
