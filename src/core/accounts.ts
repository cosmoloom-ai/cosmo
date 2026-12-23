import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { prepare, remove } from './accounts/homes'
import { cached } from './agent_auth/answers'
import { configDir } from './config/dir'
import * as home_ from './home'
import { newId, now } from './model'
import type { AgentKind, Env } from './providers/types'
import { agentHome } from './session/locate'
import { readJson, updateJson } from './store'
import { bool, fields, list, mapOf, num, str } from './util/fields'
import { FileCache } from './util/file_cache'

/**
 * Accounts of Claude Code, Codex and Antigravity that are used side by side.
 *
 * A saved account is an isolated home folder (`<config>/accounts/<provider>/<id>/home`) that a launch points the agent at. The agent's
 * own login signs in there, so adding an account never signs another one out, and Cosmo never reads, copies or moves a credential.
 * The normal login (System default) is never changed. Conversations are shared between all accounts of a provider (`accounts/homes.ts`).
 *
 * New sessions use the provider's active account; a session keeps the one it started with until it is moved to another.
 */
export type Provider = 'claude' | 'codex' | 'antigravity'

interface ProviderSpec {
  agent: AgentKind
  label: string
  /** The variable that names the folder the agent keeps its login in. */
  variable: string
  /** The folder of the normal login, which an account's home stands in for. */
  systemHome: () => string
}

const PROVIDERS: Record<Provider, ProviderSpec> = {
  claude: { agent: 'claude_code', label: 'Claude', variable: 'CLAUDE_CONFIG_DIR', systemHome: () => agentHome(null, 'CLAUDE_CONFIG_DIR', '.claude') },
  codex: { agent: 'codex', label: 'Codex', variable: 'CODEX_HOME', systemHome: () => agentHome(null, 'CODEX_HOME', '.codex') },
  // agy has no folder variable: an account gets a whole home of its own. Windows keeps the login where a home does not matter.
  antigravity: { agent: 'antigravity', label: 'Antigravity', variable: 'HOME', systemHome: home_.dir }
}

const HERE = (Object.keys(PROVIDERS) as Provider[]).filter((provider) => provider !== 'antigravity' || process.platform !== 'win32')

export const Provider = {
  /** The providers whose accounts can be kept apart on this system. */
  here: (): readonly Provider[] => HERE,
  of: (kind: AgentKind): Provider | null => HERE.find((provider) => PROVIDERS[provider].agent === kind) ?? null,
  agent: (provider: Provider): AgentKind => PROVIDERS[provider].agent,
  systemHome: (provider: Provider): string => PROVIDERS[provider].systemHome()
}

export interface Account {
  id: string
  provider: Provider
  label: string
  /** Unix seconds. */
  added: number
}

/** `accounts.json`: the saved accounts and which one each provider uses. An account is named by its id, the System default by null. */
export interface Accounts {
  list: Account[]
  /** The active account of a provider; missing: System default. */
  active: Partial<Record<Provider, string>>
  /** A session that stops on a usage limit goes on with the next account. */
  auto_switch: boolean
  /** Unix seconds until which an account is on a usage limit, by `laneKey`. */
  cooldowns?: Record<string, number>
}

/** How long a usage limit without a known reset keeps an account out. */
export const DEFAULT_COOLDOWN_SECS = 5 * 60 * 60

const laneKey = (provider: Provider, id: string | null): string => `${provider}:${id ?? 'system'}`

/** A provider only a newer Cosmo knows is kept as it is; nothing here asks for its accounts. */
function readAccount(raw: unknown): Account {
  const f = fields(raw)
  return { ...f, id: str(f.id), provider: str(f.provider, 'claude') as Provider, label: str(f.label, ''), added: num(f.added, 0) }
}

export const Accounts = {
  default: (): Accounts => ({ list: [], active: {}, auto_switch: false }),

  from(raw: unknown): Accounts {
    const f = fields(raw)
    return {
      ...f,
      list: list(f.list, readAccount),
      active: Object.fromEntries(mapOf((id) => str(id))(f.active)),
      auto_switch: bool(f.auto_switch, false),
      ...(f.cooldowns !== undefined && { cooldowns: Object.fromEntries(mapOf((until) => num(until))(f.cooldowns)) })
    }
  },

  of: (all: Accounts, provider: Provider): Account[] => all.list.filter((a) => a.provider === provider),
  get: (all: Accounts, id: string | null): Account | null => all.list.find((a) => a.id === id) ?? null,

  /** The account new sessions of `provider` use; null: System default. */
  active: (all: Accounts, provider: Provider): Account | null => ownedBy(all, provider, all.active[provider] ?? null),

  setActive(all: Accounts, provider: Provider, id: string | null): void {
    if (ownedBy(all, provider, id)) all.active[provider] = id!
    else delete all.active[provider]
  },

  /** Its home is made by `prepareHome`. */
  add(all: Accounts, provider: Provider, label: string): Account {
    const name = label.trim() || `${PROVIDERS[provider].label} ${Accounts.of(all, provider).length + 1}`
    const account: Account = { id: newId('acct').replaceAll('-', '_'), provider, label: name, added: now() }
    all.list.push(account)
    return account
  },

  /** A provider whose active account goes is back on the System default. */
  remove(all: Accounts, id: string): void {
    const account = Accounts.get(all, id)
    if (!account) return
    all.list.splice(all.list.indexOf(account), 1)
    if (all.active[account.provider] === id) delete all.active[account.provider]
    delete all.cooldowns?.[laneKey(account.provider, id)]
  },

  /** An account hit a usage limit: kept out until `until` (Unix seconds). Limits that are over at `at` are forgotten. */
  coolDown(all: Accounts, provider: Provider, id: string | null, until: number, at: number): void {
    const running = Object.entries(all.cooldowns ?? {}).filter(([, end]) => end > at)
    all.cooldowns = Object.fromEntries([...running, [laneKey(provider, id), until]])
  },

  /** When the usage limit of an account ends (Unix seconds); null: it has none at `at`. */
  coolingUntil(all: Accounts, provider: Provider, id: string | null, at: number): number | null {
    const until = all.cooldowns?.[laneKey(provider, id)] ?? 0
    return until > at ? until : null
  },

  /** The account after `current` that is not on a usage limit: System default first, then the saved ones as added. null: there is no other. */
  nextLane(all: Accounts, provider: Provider, current: string | null, at: number): { account: string | null } | null {
    const lanes = [null, ...Accounts.of(all, provider).map((a) => a.id)]
    const start = Math.max(lanes.indexOf(current), 0)
    const others = [...lanes.slice(start + 1), ...lanes.slice(0, start)]
    const free = others.find((id) => Accounts.coolingUntil(all, provider, id, at) === null)
    return free === undefined ? null : { account: free }
  }
}

const ownedBy = (all: Accounts, provider: Provider, id: string | null): Account | null => {
  const account = Accounts.get(all, id)
  return account?.provider === provider ? account : null
}

// ---- the saved accounts ----

const file = (): string => path.join(configDir(), 'accounts.json')
const saved = new FileCache<Accounts>((at) => readJson(at, Accounts.from), Accounts.default())

/** The saved accounts, shared between callers: change them only through `update`. */
export const get = (): Readonly<Accounts> => saved.get(file())

/** Change the saved accounts under the file's lock. */
export function update<R>(change: (all: Accounts) => R): R {
  const result = updateJson(file(), Accounts.from, change)
  saved.forget()
  return result
}

/** The account's own folder. */
export const home = ({ provider, id }: Account): string => path.join(configDir(), 'accounts', provider, id, 'home')

/** Makes an account's folder, or brings it up to date with the default one: before every start of its agent. */
export const prepareHome = (account: Account): Promise<void> => prepare(account.provider, home(account), Provider.systemHome(account.provider))

/** Removes the folder with the account's login; what it shares stays. */
export const deleteHome = (account: Account): Promise<void> => remove(home(account))

/** The folder a session of `provider` uses under an account; an account that is gone counts as the System default. */
export function homeFor(provider: Provider, id: string | null): string {
  const account = ownedBy(get(), provider, id)
  return account ? home(account) : Provider.systemHome(provider)
}

/** What points a run of `kind` at an account; nothing for the System default. */
export function launchEnv(kind: AgentKind, id: string | null): Env {
  const provider = Provider.of(kind)
  const account = provider && ownedBy(get(), provider, id)
  return account ? envFor(account.provider, home(account)) : []
}

/** The variables that point `provider` at the account folder `dir`. */
export function envFor(provider: Provider, dir: string): Env {
  const env: Env = [[PROVIDERS[provider].variable, dir]]
  // The Secret Service answers on the session bus whatever the home is; without a bus agy keeps the login in the home.
  if (provider === 'antigravity' && process.platform === 'linux') env.push(['DBUS_SESSION_BUS_ADDRESS', `unix:path=${path.join(dir, '.no-session-bus')}`])
  return env
}

// ---- who is signed in ----

const emails = new FileCache(readEmail, null)

/** The email in the account record of Claude's global config `config`, which holds no token. */
export const claudeEmail = (config: string): string | null => emails.get(config)

function readEmail(config: string): string | null {
  try {
    return JSON.parse(fs.readFileSync(config, 'utf8')).oauthAccount?.emailAddress || null
  } catch {
    return null
  }
}

/** Who is signed in to an account, as far as its agent leaves that to see. Login files count by being there; they are never read. */
export function signedIn(account: Account): { signed_in: boolean; who: string | null } {
  const dir = home(account)
  switch (account.provider) {
    case 'claude': {
      // On macOS the token is in the keychain, and only the account record tells.
      const who = claudeEmail(path.join(dir, '.claude.json'))
      return { signed_in: who !== null || fs.existsSync(path.join(dir, '.credentials.json')), who }
    }
    case 'codex':
      return { signed_in: fs.existsSync(path.join(dir, 'auth.json')), who: null }
    case 'antigravity': {
      const answer = cached('antigravity', account.id)
      return { signed_in: answer?.state === 'signed_in', who: answer?.who ?? null }
    }
  }
}

// ---- moving a conversation ----

/**
 * Where the conversation file `source` of the account folder `from` is in `to`, copied there when that folder does not share it. An
 * older copy, from when the conversation was there before, is replaced.
 */
export async function carryConversation(source: string, from: string, to: string): Promise<string> {
  const relative = path.relative(from, source)
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`${source} is not under ${from}`)
  const target = path.join(to, relative)
  const [now_, there] = await Promise.all([fsp.stat(source), fsp.stat(target).catch(() => null)])
  if (there && there.mtimeMs >= now_.mtimeMs) return target
  await fsp.mkdir(path.dirname(target), { recursive: true })
  await fsp.copyFile(source, target)
  return target
}
