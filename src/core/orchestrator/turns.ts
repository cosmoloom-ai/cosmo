import type { ChatEntry, ChatItem } from '../session'
import type { Turn } from '../session/history'

/** Whether an item is something the user said. */
export const isUsers = (item: ChatItem): boolean => item.type === 'user_message' || (item.type === 'message' && item.from === 'you')

/** What is in the chat since the user, or the one that asked, spoke last; the newest first. */
export function* sinceAsked(run: { chat: { entries(): readonly ChatEntry[] } }): Generator<ChatItem> {
  for (const { item } of entriesSinceAsked(run)) yield item
}

export function* entriesSinceAsked({ chat }: { chat: { entries(): readonly ChatEntry[] } }): Generator<ChatEntry> {
  const entries = chat.entries()
  for (let at = entries.length - 1; at >= 0; at--) {
    const entry = entries[at]!
    if (isUsers(entry.item)) return
    yield entry
  }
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
