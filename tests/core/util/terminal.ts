import { root } from './sandbox'
import { SH } from './windows'
import { afterEach } from 'vitest'
import { TermSession } from '../../../src/core/term'

const started: TermSession[] = []
/** Whatever a test starts ends with it. */
export function endLater(session: TermSession): TermSession {
  started.push(session)
  return session
}
afterEach(async () => {
  await Promise.all(started.splice(0).map((session) => session.kill()))
})

/** A shell script in a terminal of this process. */
export const sh = (script: string, env: [string, string][] = [], history: Uint8Array | null = null): TermSession =>
  endLater(TermSession.spawn(SH, ['-c', script], root, env, 80, 24, history))

/** Resolves when `ready` holds, which is asked whenever the session changes. */
export function until(session: Pick<TermSession, 'on'>, ready: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const look = (): void => {
      if (!ready()) return
      for (const stop of off) stop()
      resolve()
    }
    const off = [session.on('change', look), session.on('exit', look)]
    look()
  })
}

export const text = (session: TermSession): string => session.lines().join('\n')
export const shows = (session: TermSession, what: string): Promise<void> => until(session, () => text(session).includes(what))
export const ended = (session: TermSession): Promise<void> => until(session, () => session.tryWait() !== null)
