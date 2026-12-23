import { useCallback, useSyncExternalStore } from 'react'
import type { ChatEntry } from '../../../core/session/types'
import type { ChatState, SessionKey } from '../../../shared/session'
import { follow, live } from '../../lib/ipc'

export interface ChatPatch extends Omit<ChatState, 'entries'> {
  reset: boolean
  first_seq: number
  entries: ChatEntry[]
}

/** The entries after a change. Those that did not change stay the same objects, so that only what moved is drawn again. */
export function patched(entries: readonly ChatEntry[], { reset, first_seq, entries: changed }: Pick<ChatPatch, 'reset' | 'first_seq' | 'entries'>): ChatEntry[] {
  if (reset) return changed
  const kept = entries[0] && entries[0].seq < first_seq ? entries.filter(({ seq }) => seq >= first_seq) : [...entries]
  for (const entry of changed) {
    const last = kept.at(-1)
    if (!last || entry.seq > last.seq) {
      kept.push(entry)
      continue
    }
    // Changes are near the end, as a rule: a tool's result, a text that grows.
    const at = kept.findLastIndex(({ seq }) => seq <= entry.seq)
    if (kept[at]?.seq === entry.seq) kept[at] = entry
    else kept.splice(at + 1, 0, entry)
  }
  return kept
}

interface Followed {
  state: ChatState | null | undefined
  readers: Set<() => void>
  stop: () => void
  closing: number | null
}
const chats = new Map<string, Followed>()
/** A chat stays this long after its page was left: going back shows it at once. */
const LINGER_MS = 30_000

function start(key: SessionKey, id: string): Followed {
  const chat: Followed = { state: undefined, readers: new Set(), stop: () => {}, closing: null }
  chat.stop = follow(live.sessions.chat, key, (update) => {
    if ('set' in update) chat.state = update.set
    else if ('patch' in update) {
      const { reset: _reset, first_seq: _first, ...rest } = update.patch as ChatPatch
      if (chat.state) chat.state = { ...rest, entries: patched(chat.state.entries, update.patch as ChatPatch) }
    } else chat.state = null
    for (const read of chat.readers) read()
  })
  chats.set(id, chat)
  return chat
}

/** A session's chat, kept up to date; `undefined` until it is there, null when the session is gone. */
export function useChat({ root, id: run }: SessionKey): ChatState | null | undefined {
  const id = `${root} ${run}`
  const subscribe = useCallback((read: () => void) => {
    const chat = chats.get(id) ?? start({ root, id: run }, id)
    if (chat.closing !== null) window.clearTimeout(chat.closing)
    chat.closing = null
    chat.readers.add(read)
    return () => {
      chat.readers.delete(read)
      if (chat.readers.size > 0) return
      chat.closing = window.setTimeout(() => {
        chats.delete(id)
        chat.stop()
      }, LINGER_MS)
    }
  }, [id, root, run])
  return useSyncExternalStore(subscribe, () => chats.get(id)?.state)
}
