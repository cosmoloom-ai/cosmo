import { createHash } from 'node:crypto'
import path from 'node:path'
import { which } from '../process'
import { AgentKind, type Env, type Permission } from '../providers'
import { placeOf } from '../remote'
import { writeJson } from '../store'
import { tomlString } from '../toml_edit'
import { reason } from '../util/paths'
import { Access } from './access'
import { type AgentKey, agentKey, type McpServer, McpStore, vault } from './index'

/**
 * Giving an agent Cosmo's servers when a session starts, in the way each CLI documents for one run, without touching the agent's own
 * settings.
 *
 * Cosmo's own server (`cosmo mcp serve`) comes first, unless it is turned off or the workspace is on another machine (where the
 * `cosmo` path here means nothing). Its workspace and run are arguments, since an agent may start servers with few of its own
 * variables. A server of the user's with the same name takes its place.
 *
 * Saved values never appear on a command line or in a file. A command server with saved environment starts through `cosmo mcp run <id>`
 * (`bridge`), which reads them from the keychain. A URL server's saved headers travel in environment variables of the agent, which the
 * agent's configuration names; for an agent that cannot name a variable there, the bridge stands in for that server, too.
 *
 * Files written for a run are named `<run id>.mcp-<agent>.json`, so deleting a session's `<run id>.*` files takes them too.
 */

/** What a launch gets: arguments (placed before the prompt), environment, the files written for it, and the servers left out with the reason. */
export interface Delivery {
  args: string[]
  env: Env
  files: string[]
  /** Those that go into the opening of the session (ACP). */
  servers: AcpServer[]
  /** Cosmo's own server is among what it got. */
  own: boolean
  skipped: string[]
}

/** A program as the Agent Client Protocol has it. */
export interface AcpProgram {
  name: string
  command: string
  args: string[]
  env: []
}

/** A server for the opening of a session. `program`: the same one for an agent that takes none by URL. */
export type AcpServer = AcpProgram | { type: 'http'; name: string; url: string; headers: []; program: AcpProgram }

export interface Launch {
  agent: AgentKind
  permission: Permission
  /** The OpenCode started is version 2 or later. */
  opencodeV2: boolean
  /** Cosmo opens the session over the ACP, which has a place for servers. */
  acp: boolean
  /** Whether Cosmo's own server goes too (Settings → MCP servers). */
  cosmoServer: boolean
  /** With it the agent may hand work to others; `first`: it is to, so it has the tool for that from the start. */
  delegates: 'yes' | 'first' | 'no'
  /** There is an index of the project to ask. */
  knowsProject: boolean
  root: string
  /** The folder for the run's files. */
  filesDir: string
  runId: string
  /** The `cosmo` program. */
  cli: string
  /** The launch's environment so far. */
  env: Env
}

/** A saved header as the agent sees it: its value is in the environment variable `variable`. */
interface HeaderVariable {
  header: string
  variable: string
  value: string
}

/** `needs`: the variables of Cosmo's environment without which it does not find Cosmo. */
type Program = { program: string; args: string[]; needs?: string[] }
type Remote = { url: string; headers: HeaderVariable[]; bridge: Program }

/** A server as it is handed to an agent. */
type Reachable = { name: string } & (Program | Remote)

/** The servers on for the agent in the workspace, delivered to it. */
export async function forLaunch(launch: Launch): Promise<Delivery> {
  const key = agentKey(launch.agent)
  const delivery: Delivery = { args: [], env: [], files: [], servers: [], own: false, skipped: [] }
  const recipient = launch.acp ? acp : RECIPIENTS[key as AgentKey]
  if (!recipient) return delivery
  const listed = key ? McpStore.user().forLaunch(key, launch.root) : []
  const servers = await Promise.all(
    listed.map(async (server) => {
      try {
        return await reachable(server, launch, recipient.namesVariables)
      } catch (e) {
        delivery.skipped.push(`${AgentKind.label(launch.agent)}: ${server.name} is left out, as ${reason(e)}`)
        return null
      }
    }),
  )
  const usable = servers.filter((server) => server !== null)
  const isReplaced = listed.some((server) => server.name.toLowerCase() === OWN_NAME)
  const own = launch.cosmoServer && !isReplaced && placeOf(launch.root) === null
  if (own) usable.unshift(ownServer(launch))
  if (!usable.length) return delivery
  try {
    recipient.deliver(usable, launch, delivery)
    delivery.own = own
  } catch (e) {
    delivery.skipped.push(`${AgentKind.label(launch.agent)} starts without Cosmo's servers: ${reason(e)}`)
  }
  return delivery
}

/** The name Cosmo's own server has in the agents. */
export const OWN_NAME = 'cosmo'

/** Codex starts servers with a few variables of its own choice only. */
const whereCosmoIs = (): string[] => ['COSMO_CONFIG_DIR', 'COSMO_SOCKET_PATH', 'XDG_CONFIG_HOME'].filter((name) => process.env[name])

function ownServer({ cli, root, runId, delegates, knowsProject, permission }: Launch): Reachable {
  const access = Access.of(permission)
  const args = ['mcp', 'serve', '--workspace', root, '--run', runId, ...(delegates === 'yes' ? [] : [delegates === 'no' ? '--no-tasks' : '--leads']), ...(knowsProject ? [] : ['--no-project']), ...(access === 'full' ? [] : ['--access', access])]
  return { name: OWN_NAME, program: cli, args, needs: whereCosmoIs() }
}

/** How the agent reaches `server`; throws the reason why it cannot. */
async function reachable(server: McpServer, { cli, root }: Launch, namesVariables: boolean): Promise<Reachable> {
  const { name } = server
  const bridge: Program = { program: cli, args: ['mcp', 'run', server.id], needs: whereCosmoIs() }
  if (server.transport === 'command' && !server.env_keys.length) return { name, program: server.command, args: server.args }
  if (server.transport === 'http' && !server.header_keys.length) return { name, url: server.url, headers: [], bridge }
  if (server.transport === 'command' || !namesVariables) {
    if (placeOf(root) !== null) throw new Error('its saved values are in the keychain of this computer, and the agent runs on another one')
    return { name, ...bridge }
  }
  const { headers } = await vault.get(server.id).catch((e: unknown) => {
    throw new Error(`the keychain cannot be read: ${reason(e)}`)
  })
  return {
    name,
    url: server.url,
    bridge,
    headers: server.header_keys.map((header, i) => {
      const value = headers[header]
      if (value === undefined) throw new Error(`the value of ${header} is no longer in the keychain`)
      return { header, variable: headerVariable(server.id, i + 1), value }
    }),
  }
}

/**
 * The variable for a server's `n`th saved header. Named after the id, not the name, so two servers (`my-db`, `my_db`) never share one;
 * the `_TOKEN` ending keeps it out of the shell commands Codex runs (its default filter drops `*TOKEN*`).
 */
const headerVariable = (id: string, n: number): string =>
  `COSMO_MCP_${createHash('sha256').update(id).digest('hex').slice(0, 8).toUpperCase()}_HEADER_${n}_TOKEN`

const headerEnv = (servers: Reachable[]): Env =>
  servers.flatMap((server) => ('url' in server ? server.headers.map(({ variable, value }): Env[number] => [variable, value]) : []))

/** Headers as an object, their values naming the variables; nothing when there are none. */
const headersNaming = ({ headers }: Remote, reference: (variable: string) => string) =>
  headers.length ? { headers: Object.fromEntries(headers.map(({ header, variable }) => [header, reference(variable)])) } : {}

// ---- the agents ------------------------------------------------------------------

/** How one agent takes servers for a run. */
interface Recipient {
  /** The agent can take a header's value from an environment variable. */
  namesVariables: boolean
  deliver(servers: Reachable[], launch: Launch, delivery: Delivery): void
}

function writeRunFile({ filesDir, runId }: Launch, agent: string, servers: unknown, delivery: Delivery): string {
  const file = path.join(filesDir, `${runId}.mcp-${agent}.json`)
  writeJson(file, servers)
  delivery.files.push(file)
  return file
}

const byName = (servers: Reachable[], entry: (server: Reachable) => unknown) => Object.fromEntries(servers.map((server) => [server.name, entry(server)]))

const claude: Recipient = {
  namesVariables: true,
  deliver(servers, launch, delivery) {
    const mcpServers = byName(servers, (s) =>
      'url' in s ? { type: 'http', url: s.url, ...headersNaming(s, (v) => `\${${v}}`) } : { type: 'stdio', command: s.program, args: s.args },
    )
    const file = writeRunFile(launch, 'claude', { mcpServers }, delivery)
    // One word: the option takes every value after it.
    delivery.args.push(`--mcp-config=${file}`)
    delivery.env.push(...headerEnv(servers))
  },
}

/** A TOML string without escapes, which a Windows command line handles badly, when it can be written so. */
const tomlArgument = (value: string): string => (/['\x00-\x08\x0a-\x1f\x7f]/.test(value) ? tomlString(value) : `'${value}'`)

/** Overrides with dotted keys: they add to the user's servers rather than replacing them. */
const codex: Recipient = {
  namesVariables: true,
  deliver(servers, _, delivery) {
    for (const s of servers) {
      const set = (key: string, value: string) => delivery.args.push('-c', `mcp_servers.${s.name}.${key}=${value}`)
      if ('url' in s) {
        set('url', tomlArgument(s.url))
        const names = s.headers.map(({ header, variable }) => `${/^[\w-]+$/.test(header) ? header : tomlArgument(header)}=${tomlArgument(variable)}`)
        if (names.length) set('env_http_headers', `{${names.join(',')}}`)
      } else {
        set('command', tomlArgument(s.program))
        set('args', `[${s.args.map(tomlArgument).join(',')}]`)
        if (s.needs?.length) set('env_vars', `[${s.needs.map(tomlArgument).join(',')}]`)
      }
    }
    delivery.env.push(...headerEnv(servers))
  },
}

const OPENCODE_CONFIG = 'OPENCODE_CONFIG_CONTENT'

type Json = Record<string, unknown>
const asObject = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {})

/** The user's inline configuration; one with comments, or anything else a rewrite would lose, stays untouched. */
function givenOpencodeConfig(env: Env): Json {
  const text = (env.findLast(([name]) => name === OPENCODE_CONFIG)?.[1] ?? process.env[OPENCODE_CONFIG])?.trim()
  if (!text) return {}
  try {
    const config: unknown = JSON.parse(text)
    if (config === asObject(config)) return config as Json
  } catch {
    // Said below.
  }
  throw new Error(`${OPENCODE_CONFIG} is not plain JSON`)
}

/** Merged into the inline configuration the user gave; a same-named server of the user's stays. Version 2 keeps servers one level deeper. */
const opencode: Recipient = {
  namesVariables: true,
  deliver(servers, launch, delivery) {
    const config = givenOpencodeConfig(launch.env)
    const mcp = asObject(config.mcp)
    const present = launch.opencodeV2 ? asObject(mcp.servers) : mcp
    const added = servers.filter((s) => !Object.hasOwn(present, s.name))
    const entries = byName(added, (s) => ({
      ...('url' in s ? { type: 'remote', url: s.url, ...headersNaming(s, (v) => `{env:${v}}`) } : { type: 'local', command: [s.program, ...s.args] }),
      ...(launch.opencodeV2 ? {} : { enabled: true }),
    }))
    const merged = { ...present, ...entries }
    delivery.env.push(...headerEnv(added), [OPENCODE_CONFIG, JSON.stringify({ ...config, mcp: launch.opencodeV2 ? { ...mcp, servers: merged } : merged })])
  },
}

const copilot: Recipient = {
  namesVariables: false,
  deliver(servers, launch, delivery) {
    // Copilot asks which of a server's tools may be used: all of them.
    const mcpServers = byName(servers, (s) => ({ ...('url' in s ? { type: 'http', url: s.url } : { type: 'local', command: s.program, args: s.args }), tools: ['*'] }))
    delivery.args.push('--additional-mcp-config', `@${writeRunFile(launch, 'copilot', { mcpServers }, delivery)}`)
  },
}

const amp: Recipient = {
  namesVariables: false,
  deliver(servers, launch, delivery) {
    const list = byName(servers, (s) => ('url' in s ? { url: s.url } : { command: s.program, args: s.args }))
    delivery.args.push('--mcp-config', writeRunFile(launch, 'amp', list, delivery))
  },
}

/** Messages to an agent are kept until it took them, on disk too: saved headers have no place in them. */
const acp: Recipient = {
  namesVariables: false,
  deliver(servers, _, delivery) {
    // The protocol wants whole paths.
    const program = (name: string, { program, args }: Program): AcpProgram => ({ name, command: which(program) ?? program, args, env: [] })
    delivery.servers = servers.map((s) => ('url' in s ? { type: 'http', name: s.name, url: s.url, headers: [], program: program(s.name, s.bridge) } : program(s.name, s)))
  },
}

const RECIPIENTS: Record<AgentKey, Recipient> = { claude_code: claude, codex, opencode, copilot, amp }
