import type { TermSession } from './session'

/** The sessions whose program runs. */
const live = new Set<TermSession>()

export function add(session: TermSession): void {
  live.add(session)
  session.on('exit', () => live.delete(session))
}

export const remove = (session: TermSession): void => void live.delete(session)

export const all = (): readonly TermSession[] => [...live]
