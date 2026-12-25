import type { SessionKey } from '../../../shared/session'

let first: { key: SessionKey; text: string } | null = null

/** The chat of this session opens at the last place where this was said. */
export const findFirst = (key: SessionKey, text: string): void => void (first = { key, text })

/** What to look for in the chat that opens now; once. */
export function takeFirst({ root, id }: SessionKey): string | null {
  const mine = first?.key.root === root && first.key.id === id ? first.text : null
  if (mine !== null) first = null
  return mine
}
