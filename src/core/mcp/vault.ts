import * as keychain from '../util/keychain'
import { Saved } from './model'

/** Secret values in the OS keychain: one entry per server, beside Cosmo's other secrets. */
const account = (id: string) => `mcp-server:${id}`

/** The server's values (empty when it has none); throws when the keychain cannot be read. */
export async function get(id: string): Promise<Saved> {
  const text = await keychain.get(account(id))
  if (!text) return Saved.default()
  try {
    return Saved.from(JSON.parse(text))
  } catch {
    return Saved.default()
  }
}

export async function set(id: string, saved: Saved): Promise<void> {
  if (Saved.isEmpty(saved)) await delete_(id)
  else await keychain.set(account(id), JSON.stringify(Saved.toJson(saved)))
}

export async function delete_(id: string): Promise<void> {
  await keychain.delete_(account(id))
}
