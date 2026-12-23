import { askAndPrint } from './app'
import { choice, Usage } from './command'
import type { Context, Words } from './context'
import { here, named, required, type Named } from './panes'

/** An agent (its hook or plugin) about itself, to the terminal it runs in. */
interface Report extends Words, Named {
  source: string | null
  agent: string | null
  seq: number | null
}

/** A report must not hold the agent up. */
const SOON = 3000
const STATES = ['idle', 'working', 'blocked', 'unknown']

function base(a: Report): object {
  const terminal = named(a, a.words[0]) ?? here()
  if (terminal === null) throw new Usage('give a terminal or run it in a Cosmo terminal (COSMO_PANE_ID)')
  return { terminal, source: required('--source', a.source), agent: required('--agent', a.agent), seq: a.seq }
}

export async function report(c: Context, a: Report & { state: string | null; message: string | null; session: string | null }): Promise<void> {
  const state = choice('--state', required('--state', a.state), STATES)
  await askAndPrint(c, 'agent.report', { ...base(a), state, message: a.message, session: a.session?.trim() ? a.session : null }, SOON)
}

export async function reportSession(c: Context, a: Report & { session: string | null }): Promise<void> {
  await askAndPrint(c, 'agent.report', { ...base(a), session: required('--session', a.session) }, SOON)
}

export const release = (c: Context, a: Report): Promise<void> => askAndPrint(c, 'agent.release', base(a), SOON)
