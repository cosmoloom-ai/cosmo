/** Texts in the system's keychain (macOS Keychain, Windows Credential Manager, Secret Service on Linux) under the service `cosmo`. */
const SERVICE = 'cosmo'

/** Test runs never touch the user's keychain. */
const memory = process.env.VITEST || process.env.COSMO_KEYCHAIN === 'memory' ? new Map<string, string>() : null

/** On Linux only the store that lasts: the library would else fall back, silently, to one emptied at logout. */
async function entry(account: string) {
  const { AsyncEntry } = await import('@napi-rs/keyring')
  return new AsyncEntry(SERVICE, account, { linux: { store: 'secret-service' } })
}

/** null: there is none. Throws when the keychain cannot be read (locked, refused). */
export async function get(account: string): Promise<string | null> {
  return (memory ? memory.get(account) : await (await entry(account)).getPassword()) || null
}

export async function set(account: string, text: string): Promise<void> {
  if (memory) memory.set(account, text)
  else await (await entry(account)).setPassword(text)
}

export async function delete_(account: string): Promise<void> {
  if (memory) memory.delete(account)
  else await (await entry(account)).deleteCredential()
}
