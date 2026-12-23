import { type Draft, type DraftKind, cleanName, type Pair, validName } from './model'
import { nameFromCommand, nameFromUrl } from './names'

/** How a config file writes its server entries. */
export type Spelling =
  /** An `mcpServers` object: Claude Code, Cursor, Copilot, Droid, Amp, Antigravity. */
  | 'mcp_servers'
  /** An `mcpServers` block pasted from any client's docs (Cline's `streamableHttp`, per-tool `autoApprove` lists). */
  | 'pasted'
  /** Gemini CLI: a plain `url` is SSE, `httpUrl` streamable HTTP. */
  | 'gemini'
  /** OpenCode: `type: local|remote`, the command as one array, `environment`. */
  | 'open_code'
  /** Codex's `[mcp_servers.<name>]` tables (`http_headers`). */
  | 'codex_toml'
  /** Grok's `[mcp_servers.<name>]` tables (`headers`). */
  | 'grok_toml'

/** One entry, read into Cosmo's terms. */
export interface Entry {
  /** Its key in the file. */
  config_name: string
  draft: Draft
  /** The agent keeps it but does not start it. */
  disabled: boolean
}

type Raw = Record<string, unknown>

interface Reader {
  /** The keys Cosmo reads, and the ones it may drop without changing what the server does. Any other key leaves the entry out. */
  known: Set<string>
  /** A value the agent fills in when it starts the server. */
  placeholder: RegExp
  read(raw: Raw): DraftKind | null
}

const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string'

/** A list of strings; absent is empty, anything else `null`. */
const texts = (v: unknown): string[] | null => (v === undefined ? [] : Array.isArray(v) && v.every(isText) ? v : null)

/** A string-to-string object; absent is empty, anything else `null`. */
function pairs(v: unknown): Pair[] | null {
  if (v === undefined) return []
  return isRaw(v) && Object.values(v).every(isText) ? (Object.entries(v) as Pair[]) : null
}

function program(command: unknown, rawArgs: unknown, rawEnv: unknown): DraftKind | null {
  const [args, env] = [texts(rawArgs), pairs(rawEnv)]
  return isText(command) && args && env ? { kind: 'command', command, args, env } : null
}

function remote(url: unknown, rawHeaders: unknown): DraftKind | null {
  const headers = pairs(rawHeaders)
  return isText(url) && headers ? { kind: 'http', url, headers } : null
}

const HTTP = [undefined, 'http', 'streamable-http']
const PASTED_HTTP = [...HTTP, 'streamableHttp', 'streamable_http']

const transportOf = (raw: Raw): unknown => raw.type ?? raw.transport

/** The `mcpServers` family. `isSse` tells the servers this client reads as SSE, which Cosmo does not speak. */
const jsonReader =
  (streamable: unknown[], isSse: (raw: Raw) => boolean, httpUrlWins = false) =>
  (raw: Raw): DraftKind | null => {
    const transport = transportOf(raw)
    // Copilot calls stdio `local`.
    if (isText(raw.command)) return [undefined, 'stdio', 'local'].includes(transport as string) ? program(raw.command, raw.args, raw.env) : null
    if (!streamable.includes(transport)) return null
    if ('httpUrl' in raw) {
      const ambiguous = transport !== undefined && !httpUrlWins && ('url' in raw || 'serverUrl' in raw)
      return ambiguous ? null : remote(raw.httpUrl, raw.headers)
    }
    return isSse(raw) ? null : remote(raw.url ?? raw.serverUrl, raw.headers)
  }

const tomlReader = (headersKey: string) => (raw: Raw): DraftKind | null => {
  if (isText(raw.command)) return raw.type === undefined || raw.type === 'stdio' ? program(raw.command, raw.args, raw.env) : null
  return HTTP.includes(raw.type as string) ? remote(raw.url, raw[headersKey]) : null
}

function readOpenCode(raw: Raw): DraftKind | null {
  if (raw.type === 'remote') return remote(raw.url, raw.headers)
  const [command, ...args] = (raw.type === 'local' && texts(raw.command)) || []
  return program(command, args, raw.environment)
}

const FILLED_IN = /\$\{|\{env:|\{file:/
const JSON_KEYS = ['command', 'args', 'env', 'url', 'httpUrl', 'serverUrl', 'headers', 'type', 'transport', 'enabled', 'disabled', 'timeout', 'description']
const APPROVALS = ['autoApprove', 'alwaysAllow']

const READERS: Record<Spelling, Reader> = {
  mcp_servers: { known: new Set(JSON_KEYS), placeholder: FILLED_IN, read: jsonReader(HTTP, () => false) },
  pasted: {
    known: new Set([...JSON_KEYS, ...APPROVALS]),
    placeholder: FILLED_IN,
    // An untyped entry with per-tool approvals is a Cline SSE server.
    read: jsonReader(PASTED_HTTP, (raw) => transportOf(raw) === undefined && APPROVALS.some((key) => key in raw)),
  },
  gemini: {
    known: new Set(['command', 'args', 'env', 'url', 'httpUrl', 'headers', 'type', 'timeout', 'description', 'trust']),
    // Gemini also expands a bare `$NAME`.
    placeholder: /\$\{|\{env:|\{file:|\$[A-Za-z_]/,
    read: jsonReader(HTTP, (raw) => raw.type !== 'http', true),
  },
  open_code: {
    known: new Set(['command', 'environment', 'url', 'headers', 'type', 'enabled', 'disabled', 'timeout']),
    placeholder: FILLED_IN,
    read: readOpenCode,
  },
  codex_toml: {
    known: new Set(['command', 'args', 'env', 'url', 'http_headers', 'enabled', 'startup_timeout_sec', 'startup_timeout_ms', 'tool_timeout_sec']),
    placeholder: FILLED_IN,
    read: tomlReader('http_headers'),
  },
  grok_toml: {
    known: new Set(['command', 'args', 'env', 'url', 'headers', 'type', 'enabled', 'startup_timeout_sec', 'tool_timeout_sec', 'tool_timeouts']),
    placeholder: FILLED_IN,
    read: tomlReader('headers'),
  },
}

/** Copilot's `tools: ["*"]` ("every tool") changes nothing. */
const isEveryTool = (key: string, value: unknown): boolean => key === 'tools' && Array.isArray(value) && value.length === 1 && value[0] === '*'

const valuesOf = (kind: DraftKind): string[] =>
  kind.kind === 'http' ? [kind.url, ...kind.headers.map(([, v]) => v)] : [kind.command, ...kind.args, ...kind.env.map(([, v]) => v)]

/** One entry as `spelling` writes it, or `null` when Cosmo cannot hand it on faithfully. */
export function readEntry(name: string, raw: unknown, spelling: Spelling): Entry | null {
  const reader = READERS[spelling]
  if (!isRaw(raw) || !Object.entries(raw).every(([key, value]) => reader.known.has(key) || isEveryTool(key, value))) return null
  const kind = reader.read(raw)
  if (!kind || valuesOf(kind).some((value) => reader.placeholder.test(value))) return null
  const usable = validName(name) ? name : cleanName(name)
  const fallback = () => (kind.kind === 'http' ? nameFromUrl(kind.url) : nameFromCommand(kind.command, kind.args))
  return { config_name: name, draft: { name: usable || fallback(), kind }, disabled: raw.disabled === true || raw.enabled === false }
}
