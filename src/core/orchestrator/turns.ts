import type { ChatEntry, ChatItem } from '../session'
import type { Turn } from '../session/history'
import type { Report } from './types'

/** Whether an item is something the user said. */
export const isUsers = (item: ChatItem): boolean => item.type === 'user_message' || (item.type === 'message' && item.from === 'you')

/** What the agent said last about its work (`cosmo done`), unless the user has said something since. */
export function lastReport(entries: readonly ChatEntry[]): Report | null {
  const item = entries.findLast(({ item }) => isUsers(item) || (item.type === 'done' && item.summary !== ''))?.item
  return item?.type === 'done' ? { ok: item.ok, text: item.summary } : null
}

/** What the user and the agent said, oldest first. */
export function turnsOf(entries: readonly ChatEntry[]): Turn[] {
  const turns: Turn[] = []
  for (const { item } of entries) {
    const user = isUsers(item)
    if (!user && item.type !== 'agent_text') continue
    const { text } = item as { text: string }
    const last = turns.at(-1)
    // An agent's reply comes in pieces, between its tools.
    if (!user && last && !last.user) last.text += `\n\n${text}`
    else turns.push({ user, text })
  }
  return turns
}
