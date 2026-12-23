import * as control from '../core/control'
import type { Context } from './context'
import { Exit } from './exit'

/** The app with this workspace open, else the newest one running. */
export async function app(c: Context): Promise<control.Instance> {
  const found = control.pick(await control.instances(), c.root)
  if (!found) throw control.CallError.notRunning()
  return found
}

/** Asks the running app; an error is told in words. */
export const call = async (c: Context, method: string, params: object, timeoutMs = 15_000): Promise<any> =>
  control.call(await app(c), method, params, c.root, timeoutMs)

/**
 * Asks the running app for a script (`cosmo pane …`, `cosmo tab …`): an error is one JSON line on
 * standard error, `{"id", "error": {"code", "message"}}`.
 */
export async function ask(c: Context, method: string, params: object, timeoutMs = 30_000): Promise<any> {
  try {
    return await call(c, method, params, timeoutMs)
  } catch (e) {
    throw asLine(method, e)
  }
}

export function asLine(method: string, e: unknown): unknown {
  if (!(e instanceof control.CallError)) return e
  const error = e.body ?? { code: e.kind === 'io' ? 'failed' : e.kind, message: e.message }
  return new Exit(1, JSON.stringify({ id: `cli:${method}`, error }))
}

/** The answer of a script command: one line, `{"id", "result"}`. */
export const printAnswer = (c: Context, method: string, result: unknown): void => c.say(JSON.stringify({ id: `cli:${method}`, result }))

export async function askAndPrint(c: Context, method: string, params: object, timeoutMs?: number): Promise<void> {
  printAnswer(c, method, await ask(c, method, params, timeoutMs))
}

/** The app ends every wait after an hour. */
const LONGEST_WAIT = 3_600_000

/** How long to wait for an answer that may take `timeoutMs` (null: as long as the app waits). */
export const patience = (timeoutMs: number | null): number => Math.min(timeoutMs ?? LONGEST_WAIT, LONGEST_WAIT) + 10_000
