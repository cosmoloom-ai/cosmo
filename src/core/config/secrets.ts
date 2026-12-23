import { specOf } from '../providers/catalog'
import type { AgentKind } from '../providers/types'
import { logWarn } from '../store/log'
import * as keychain from '../util/keychain'
import { reason } from '../util/paths'

/** The API keys of agents, in the system's keychain. Agents of one vendor share an entry. */

/** The key for `kind`; null when there is none or the keychain does not give it (the log says why). */
export async function get(kind: AgentKind): Promise<string | null> {
  const slot = specOf(kind).key_slot
  if (!slot) return null
  try {
    return await keychain.get(slot)
  } catch (e) {
    logWarn(`the key of ${specOf(kind).name} could not be read: ${reason(e)}`)
    return null
  }
}

/** Keep a key; an empty one deletes it. */
export async function set(kind: AgentKind, key: string): Promise<void> {
  const { key_slot: slot, name } = specOf(kind)
  if (!slot) throw new Error(`${name} takes no API key`)
  if (key.trim()) await keychain.set(slot, key.trim())
  else await keychain.delete_(slot)
}
