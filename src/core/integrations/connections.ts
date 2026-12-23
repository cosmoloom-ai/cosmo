import path from 'node:path'
import { configDir } from '../config/dir'
import { readJson, updateJson } from '../store'
import { Emitter } from '../util/emitter'
import { bool, fields, list, oneOf, str, strs } from '../util/fields'
import * as system from '../util/keychain'
import { comparable, reason } from '../util/paths'
import { IntegrationError } from './errors'
import { hostName, hostOf } from './urls'

const LABELS = { linear: 'Linear', jira: 'Jira', gitlab: 'GitLab', bitbucket: 'Bitbucket', 'azure-devops': 'Azure DevOps', gitea: 'Gitea' } as const

/** What Settings → Integrations connects. */
export type Provider = keyof typeof LABELS

export const Provider = {
  all: (): Provider[] => Object.keys(LABELS) as Provider[],
  fromId: (id: string): Provider | null => (id in LABELS ? (id as Provider) : null),
  label: (p: Provider): string => LABELS[p]
}

/** `token`: a token on its own; `basic`: `email` (or a user name) and a token or password; `cli`: the signed-in `glab`, no token saved. */
export type Auth = 'token' | 'basic' | 'cli'

/** One connected account, without its secret. */
export interface Connection {
  provider: Provider
  /** The site: a Jira site, a self-hosted GitLab or Gitea, an Azure DevOps Server collection. Empty for the service's own cloud. */
  url: string
  email: string
  auth: Auth
  /** Jira: Server or Data Center instead of Cloud. */
  server: boolean
  /** Where its API is, when that is not the usual place. Jira: the Atlassian gateway, for a token that only works through it. */
  api_base: string
  /** Whose credential it is, as the service said on connecting. */
  account: string
  teams: string[]
}

export interface Credential {
  conn: Connection
  secret: string
}

const CLOUD_HOSTS: Partial<Record<Provider, string>> = { gitlab: 'gitlab.com', bitbucket: 'bitbucket.org', 'azure-devops': 'dev.azure.com' }

export const Connection = {
  default: (provider: Provider): Connection => ({ provider, url: '', email: '', auth: 'token', server: false, api_base: '', account: '', teams: [] }),
  /** Fields and providers of a newer version stay as they are. */
  from(raw: unknown): Connection {
    const o = fields(raw)
    return {
      ...o,
      provider: str(o.provider, '') as Provider,
      url: str(o.url, ''),
      email: str(o.email, ''),
      auth: oneOf<Auth>(o.auth, ['token', 'basic', 'cli'], 'token'),
      server: bool(o.server, false),
      api_base: str(o.api_base, ''),
      account: str(o.account, ''),
      teams: strs(o.teams)
    }
  },
  /** Its name in the keychain: one per provider and site. */
  slot: (c: Connection): string => (c.url ? `${c.provider}:${hostOf(c.url)}` : c.provider),
  /** The host whose repositories its credential is for, without the port; null when there is none. */
  host: (c: Connection): string | null => hostName(hostOf(c.url)) || (CLOUD_HOSTS[c.provider] ?? null)
}

interface Book {
  connections: Connection[]
  /** Repository root → where its Issues page looks (`github`, `projects`, `linear`…). */
  sources: Record<string, string>
}

const readBook = (raw: unknown): Book => {
  const o = fields(raw)
  return { ...o, connections: list(o.connections, Connection.from), sources: { ...fields(o.sources) } as Record<string, string> }
}

const file = (): string => path.join(configDir(), 'integrations.json')
const events = new Emitter<{ change: void }>()

function update(change: (book: Book) => void): void {
  updateJson(file(), readBook, change)
  events.emit('change')
}

/** Told when this process adds or removes a connection. */
export const onChange = (listener: () => void): (() => void) => events.on('change', listener)

/** The saved connections of a provider (Jira may have several sites), or all of them. */
export function connections(provider?: Provider): Connection[] {
  const all = readJson(file(), readBook).connections
  return all.filter((c) => (provider ? c.provider === provider : Provider.fromId(c.provider)))
}

/** The source last chosen for a repository. */
export function source(root: string): string | null {
  const { sources } = readJson(file(), readBook)
  return sources[root] ?? null
}

export function setSource(root: string, name: string): void {
  updateJson(file(), readBook, ({ sources }) => {
    // One entry per folder, however its path was spelled before.
    for (const key of Object.keys(sources)) if (key !== root && comparable(key) === comparable(root)) delete sources[key]
    sources[root] = name
  })
}

/** Where tokens are kept. */
export interface Secrets {
  get(slot: string): Promise<string | null>
  set(slot: string, secret: string): Promise<void>
  delete(slot: string): Promise<void>
}

const known = new Map<string, Promise<string | null>>()

/** The system's keychain, asked once per slot. One that is locked right now is asked again next time: that is not "no token". */
export const keychain: Secrets = {
  get(slot) {
    let secret = known.get(slot)
    if (!secret) {
      secret = system.get(account(slot))
      known.set(slot, secret)
      secret.catch(() => known.delete(slot))
    }
    return secret
  },
  async set(slot, secret) {
    await system.set(account(slot), secret)
    known.set(slot, Promise.resolve(secret))
  },
  async delete(slot) {
    known.delete(slot)
    await system.delete_(account(slot))
  }
}

const account = (slot: string): string => `integration.${slot}`

/** A connection with its secret; throws `not_connected` when there is none, and the keychain's own error when it cannot be read. */
export async function credential(conn: Connection | null | undefined, secrets: Secrets = keychain): Promise<Credential> {
  if (!conn) throw new IntegrationError('not_connected')
  if (conn.auth === 'cli') return { conn, secret: '' }
  const secret = await secrets.get(Connection.slot(conn)).catch((e: unknown) => {
    throw new IntegrationError('tool', reason(e))
  })
  if (!secret) throw new IntegrationError('not_connected')
  return { conn, secret }
}

/** Check a credential with its service, saving nothing; the connection with the account's name filled in. */
export async function verify({ conn, secret }: Credential): Promise<Connection> {
  return { ...conn, ...(await signedIn({ conn, secret: secret.trim() })) }
}

async function signedIn(cred: Credential): Promise<Partial<Connection>> {
  switch (cred.conn.provider) {
    case 'linear':
      return { account: await (await import('./linear')).verify(cred) }
    case 'jira':
      return (await import('./jira')).verify(cred)
    case 'gitlab':
      return { account: await (await import('./gitlab')).verify(cred) }
    case 'bitbucket':
      return { account: await (await import('./bitbucket')).verify(cred) }
    case 'azure-devops':
      return { account: await (await import('./azure_devops')).verify(cred) }
    case 'gitea':
      return { account: await (await import('./gitea')).verify(cred) }
  }
}

/** Check a credential, then save it: the secret to the keychain, the rest to `integrations.json`. */
export async function connect(cred: Credential, secrets: Secrets = keychain): Promise<Connection> {
  const conn = await verify(cred)
  const slot = Connection.slot(conn)
  try {
    if (conn.auth !== 'cli') await secrets.set(slot, cred.secret.trim())
    update((book) => {
      book.connections = [...book.connections.filter((c) => Connection.slot(c) !== slot), conn]
    })
  } catch (e) {
    throw new IntegrationError('tool', reason(e))
  }
  return conn
}

/** Forget a connection and delete its secret. */
export async function disconnect(slot: string, secrets: Secrets = keychain): Promise<void> {
  update((book) => {
    book.connections = book.connections.filter((c) => Connection.slot(c) !== slot)
  })
  await secrets.delete(slot)
}
