import { which } from '../process'

/** Longest server name. */
const NAME_MAX = 64

/**
 * A server name every agent config takes as a key (Codex's TOML `mcp_servers.<name>` too): ASCII letters, digits, `-` and `_`,
 * starting with a letter or digit, at most 64 long.
 */
export const validName = (name: string): boolean => name.length <= NAME_MAX && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)

/** The nearest valid name (`My Server.v2` → `My-Server-v2`); empty when nothing is left. */
export function cleanName(raw: string): string {
  const joined = raw.split(/[^A-Za-z0-9_-]+/).filter(Boolean).join('-')
  return joined.replace(/^[^A-Za-z0-9]+/, '').slice(0, NAME_MAX).replace(/-+$/, '')
}

/** `name` cut so that it stays valid with `suffix` behind it. */
export const nameWithSuffix = (name: string, suffix: string): string => name.slice(0, NAME_MAX - suffix.length) + suffix

// ---- how a server is reached ---------------------------------------------------

/** A program the agent starts (stdio). The values of `env_keys` are in the keychain. */
export interface CommandEndpoint {
  transport: 'command'
  command: string
  args: string[]
  env_keys: string[]
}

/** Streamable HTTP. The values of `header_keys` are in the keychain; with no headers the agent's own CLI signs in. */
export interface HttpEndpoint {
  transport: 'http'
  url: string
  header_keys: string[]
}

export type Endpoint = CommandEndpoint | HttpEndpoint

/** A command-line word as it would be typed. */
export const quoteWord = (word: string): string => (/^[^\s"']+$/.test(word) ? word : `"${word.replaceAll('"', '\\"')}"`)

/** The URL, or the command line that starts the server. */
const endpointDetail = (e: Endpoint): string => (e.transport === 'http' ? e.url : [e.command, ...e.args].map(quoteWord).join(' '))

/** Two definitions with the same key are one server: the URL (without a trailing slash), or the program and its arguments. */
export const mergeKey = (e: Endpoint): string => (e.transport === 'http' ? `url ${e.url.replace(/\/+$/, '')}` : `run ${[e.command, ...e.args].join('\0')}`)

// ---- where it is on ------------------------------------------------------------

/**
 * The workspaces a server is on in: `default_on`, except the workspaces listed, which have the opposite. "Only a and b" is
 * `default_on: false, except: [a, b]`. Keys are `workspaceKey`s.
 */
export interface Workspaces {
  default_on: boolean
  except: string[]
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string'
const texts = (v: unknown): string[] | null => (v === undefined ? [] : Array.isArray(v) && v.every(isText) ? v : null)
const unique = (list: string[]): string[] => [...new Set(list)]

export const Workspaces = {
  default: (): Workspaces => ({ default_on: true, except: [] }),
  only: (keys: string[]): Workspaces => ({ default_on: false, except: keys }),
  isAll: (w: Workspaces): boolean => w.default_on && w.except.length === 0,

  /**
   * Reads the current shape and the earlier one (`later` with `on` / `off` lists). A shape Cosmo does not know is on nowhere, never
   * on everywhere.
   */
  from(raw: unknown): Workspaces {
    if (raw === undefined) return Workspaces.default()
    if (isObject(raw) && typeof raw.default_on === 'boolean') {
      const except = texts(raw.except)
      if (except) return { default_on: raw.default_on, except: unique(except) }
    }
    if (isObject(raw) && typeof raw.later === 'boolean') {
      const except = texts(raw.later ? raw.off : raw.on)
      if (except) return { default_on: raw.later, except: unique(except) }
    }
    return Workspaces.only([])
  },

  /** A session in no workspace (`null`) follows the default. */
  isOn: (w: Workspaces, key: string | null): boolean => w.default_on !== (key !== null && w.except.includes(key)),

  /** One workspace's checkbox. */
  with(w: Workspaces, key: string, on: boolean): Workspaces {
    const others = w.except.filter((k) => k !== key)
    return { default_on: w.default_on, except: on === w.default_on ? others : [...others, key] }
  },

  /** The "workspaces added later" checkbox (the default); the workspaces in `known` keep what they have now. */
  withLater(w: Workspaces, later: boolean, known: string[]): Workspaces {
    if (later === w.default_on) return w
    return { default_on: later, except: unique(known).filter((k) => Workspaces.isOn(w, k) !== later) }
  },
}

/** A workspace's key: its folder with `/` separators and no trailing one (lower case on Windows, whose paths ignore case). */
export function workspaceKey(folder: string): string {
  const key = folder.replaceAll('\\', '/').replace(/\/+$/, '') || '/'
  return process.platform === 'win32' ? key.toLowerCase() : key
}

// ---- a server of the list ------------------------------------------------------

export type McpServer = Endpoint & {
  /** Stays when the server is renamed. */
  id: string
  name: string
  /** Agents (`agentKey`s) it is switched off for. */
  agents_off: string[]
  /** It was switched off for all, also for those that come later; these were switched on again. null: it is on for all but `agents_off`. */
  agents_only: string[] | null
  workspaces: Workspaces
}

/** What Cosmo can tell is wrong with a server without starting it. */
export type Problem = 'command_not_found'

/** The fields this version writes; any other field of a saved server is kept as it is. */
const OWN_FIELDS = new Set(['id', 'name', 'transport', 'command', 'args', 'env_keys', 'url', 'header_keys', 'agents_off', 'agents_only', 'workspaces'])

/** The agents that take Cosmo's servers in a way of their own, in Settings' order. Every other one that is connected gets them over the ACP. */
export const AGENT_KEYS = ['claude_code', 'codex', 'opencode', 'copilot', 'amp'] as const
export type AgentKey = (typeof AGENT_KEYS)[number]

/** Earlier versions gave servers to these five only, and wrote "off for all" as their names. */
function onlyFrom(only: unknown, off: string[]): string[] | null {
  if (only === undefined) return AGENT_KEYS.every((key) => off.includes(key)) ? [] : null
  return only === null ? null : (texts(only) ?? [])
}

function endpointFrom(raw: Record<string, unknown>): Endpoint | null {
  if (raw.transport === 'command') {
    const [args, env_keys] = [texts(raw.args), texts(raw.env_keys)]
    return isText(raw.command) && args && env_keys ? { transport: 'command', command: raw.command, args, env_keys } : null
  }
  if (raw.transport === 'http') {
    const header_keys = texts(raw.header_keys)
    return isText(raw.url) && header_keys ? { transport: 'http', url: raw.url, header_keys } : null
  }
  return null
}

export const McpServer = {
  /** A saved server, or `null` for one this version cannot read (a newer Cosmo's). */
  from(raw: unknown): McpServer | null {
    if (!isObject(raw) || !isText(raw.id) || !isText(raw.name)) return null
    const endpoint = endpointFrom(raw)
    const agents_off = texts(raw.agents_off)
    if (!endpoint || !agents_off) return null
    const agents_only = onlyFrom(raw.agents_only, agents_off)
    return { id: raw.id, name: raw.name, ...endpoint, agents_off: agents_only ? [] : agents_off, agents_only, workspaces: Workspaces.from(raw.workspaces) }
  },

  /** How it is saved over `previous`, the entry it was read from. */
  toJson(s: McpServer, previous?: unknown): Record<string, unknown> {
    const endpoint = s.transport === 'http' ? { url: s.url, header_keys: s.header_keys } : { command: s.command, args: s.args, env_keys: s.env_keys }
    const json: Record<string, unknown> = { id: s.id, name: s.name, transport: s.transport, ...endpoint, workspaces: s.workspaces }
    const { agents_only: only } = s
    // An earlier version knows `agents_off` alone.
    json.agents_off = only ? AGENT_KEYS.filter((key) => !only.includes(key)) : s.agents_off
    if (only || AGENT_KEYS.every((key) => s.agents_off.includes(key))) json.agents_only = only
    for (const optional of ['env_keys', 'header_keys', 'agents_off']) if ((json[optional] as string[] | undefined)?.length === 0) delete json[optional]
    const unknown = isObject(previous) ? Object.entries(previous).filter(([key]) => !OWN_FIELDS.has(key)) : []
    return Object.assign(json, Object.fromEntries(unknown))
  },

  detail: (s: McpServer): string => endpointDetail(s),
  isHttp: (s: McpServer): boolean => s.transport === 'http',
  /** The names of its secret values. */
  savedKeys: (s: McpServer): string[] => (s.transport === 'http' ? s.header_keys : s.env_keys),
  isOnForAgent: ({ agents_off, agents_only }: McpServer, agent: string): boolean => (agents_only ? agents_only.includes(agent) : !agents_off.includes(agent)),
  /** Whether `agent` gets it in the workspace `key`. */
  isOnFor: (s: McpServer, agent: string, key: string | null): boolean => McpServer.isOnForAgent(s, agent) && Workspaces.isOn(s.workspaces, key),
  mergeKey: (s: McpServer): string => mergeKey(s),
  problem: (s: McpServer): Problem | null => (s.transport === 'command' && which(s.command) === null ? 'command_not_found' : null),
}

// ---- adding and editing --------------------------------------------------------

export type Pair = [name: string, value: string]

export type DraftKind = { kind: 'command'; command: string; args: string[]; env: Pair[] } | { kind: 'http'; url: string; headers: Pair[] }

/** A server as given (typed, pasted or read from an agent's config), secret values included. */
export interface Draft {
  name: string
  kind: DraftKind
}

/** A server's secret values (environment or header values); only ever in the keychain. */
export interface Saved {
  env: Record<string, string>
  headers: Record<string, string>
}

const textMap = (raw: unknown): Record<string, string> => Object.fromEntries(isObject(raw) ? Object.entries(raw).filter((e): e is Pair => isText(e[1])) : [])

export const Saved = {
  default: (): Saved => ({ env: {}, headers: {} }),
  from: (raw: unknown): Saved => (isObject(raw) ? { env: textMap(raw.env), headers: textMap(raw.headers) } : Saved.default()),
  isEmpty: (s: Saved): boolean => Object.keys(s.env).length + Object.keys(s.headers).length === 0,

  toJson: (s: Saved): Partial<Saved> => Object.fromEntries(Object.entries(s).filter(([, values]) => Object.keys(values).length > 0)),

  /** Values left empty take `old`'s value for the same name (an edit that does not retype a secret keeps it). */
  keepingBlanksFrom(s: Saved, old: Saved): Saved {
    const fill = (values: Record<string, string>, before: Record<string, string>) =>
      Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value || (before[key] ?? '')]))
    return { env: fill(s.env, old.env), headers: fill(s.headers, old.headers) }
  },
}

const pairs = (d: Draft): Pair[] => (d.kind.kind === 'http' ? d.kind.headers : d.kind.env)

export const Draft = {
  command: (name: string, command: string, args: string[]): Draft => ({ name, kind: { kind: 'command', command, args, env: [] } }),
  http: (name: string, url: string): Draft => ({ name, kind: { kind: 'http', url, headers: [] } }),

  /** How it is stored (the values go to the keychain). */
  endpoint(d: Draft): Endpoint {
    const names = unique(pairs(d).map(([name]) => name))
    return d.kind.kind === 'http'
      ? { transport: 'http', url: d.kind.url.trim(), header_keys: names }
      : { transport: 'command', command: d.kind.command.trim(), args: d.kind.args, env_keys: names }
  },

  values(d: Draft): Saved {
    const values = Object.fromEntries(pairs(d))
    return d.kind.kind === 'http' ? { env: {}, headers: values } : { env: values, headers: {} }
  },

  detail: (d: Draft): string => endpointDetail(Draft.endpoint(d)),

  /** Refuses what no agent could use. */
  validate(d: Draft) {
    if (!validName(d.name)) throw new Error(`“${d.name}” can't be a server name: use letters, digits, - and _ (up to ${NAME_MAX})`)
    const badName = (forbidden: RegExp) => pairs(d).find(([name]) => !name.trim() || forbidden.test(name))?.[0]
    if (d.kind.kind === 'command') {
      if (!d.kind.command.trim()) throw new Error('a command server needs the command that starts it')
      const bad = badName(/[=\0]/)
      if (bad !== undefined) throw new Error(`“${bad}” can't be an environment variable name`)
    } else {
      if (!/^https?:\/\//i.test(d.kind.url.trim())) throw new Error('a server URL starts with https:// or http://')
      const bad = badName(/[:\s]/)
      if (bad !== undefined) throw new Error(`“${bad}” can't be a header name`)
      if (pairs(d).some(([, value]) => /[\r\n]/.test(value))) throw new Error("a header value can't hold a line break")
    }
    if (pairs(d).some(([, value]) => value.includes('\0'))) throw new Error("a saved value can't hold a NUL character")
  },
}
