import * as mcp from '../core/mcp'
import { AgentKind } from '../core/providers'
import { findWorkspace } from '../core/store'
import { canonical } from '../core/util/paths'
import { Usage } from './command'
import { pad, type Context, type Words } from './context'
import { Exit } from './exit'
import { folderOf, pathOf } from './paths'

const { McpServer } = mcp
const store = (): mcp.McpStore => mcp.McpStore.user()

function find(name: string): mcp.McpServer {
  const server = store().get(name)
  if (!server) throw new Error(`no MCP server named ${name}; see \`cosmo mcp list\``)
  return server
}

export function list(c: Context): void {
  const all = store().list()
  const rows = all.map((s) => ({
    id: s.id,
    name: s.name,
    transport: s.transport,
    detail: McpServer.detail(s),
    savedValues: McpServer.savedKeys(s),
    agentsOff: s.agents_off,
    agentsOnly: s.agents_only,
    workspaces: { defaultOn: s.workspaces.default_on, except: s.workspaces.except }
  }))
  c.answer(rows, () => {
    if (all.length === 0) c.say('No MCP servers yet. Add one with `cosmo mcp add`, or `cosmo mcp import` to see the ones your agents have.')
    for (const s of all) c.say(`${pad(s.name, 20)} ${McpServer.detail(s)}${notes(s)}`)
  })
}

function notes(s: mcp.McpServer): string {
  const { default_on, except } = s.workspaces
  const found = [
    s.agents_only ? (s.agents_only.length ? `only for ${s.agents_only.join(', ')}` : 'off for every agent') : s.agents_off.length && `off for ${s.agents_off.join(', ')}`,
    !mcp.Workspaces.isAll(s.workspaces) && `${default_on ? 'all workspaces but' : 'only'} ${except.join(', ')}`,
    McpServer.savedKeys(s).length && `saved: ${McpServer.savedKeys(s).join(', ')}`
  ].filter(Boolean)
  return found.length ? `  (${found.join('; ')})` : ''
}

interface Add extends Words {
  tail: string[]
  header: string[]
  env: string[]
  paste: string | null
}

export async function add(c: Context, a: Add): Promise<void> {
  for (const draft of a.paste === null ? [draftOf(a)] : (await import('../core/mcp/paste')).parse(a.paste)) {
    const server = await store().add(draft)
    c.say(`Added ${server.name} (${McpServer.detail(server)}). New agent sessions get it.`)
  }
}

/** `<name> <url>`, or `<name> -- <command> [args…]`. */
function draftOf({ words: [name, url], tail: [command, ...args], header, env }: Add): mcp.Draft {
  if (name === undefined || (url === undefined) === (command === undefined)) throw new Usage()
  if (command !== undefined) return { name, kind: { kind: 'command', command, args, env: env.map((e) => pair(e, '=', 'the variable as KEY=VALUE')) } }
  const headers = header.map((h) => pair(h, ':', 'the header as "Name: value"')).map(([key, value]): mcp.Pair => [key.trim(), value.trim()])
  return { name, kind: { kind: 'http', url: url!, headers } }
}

function pair(text: string, separator: string, form: string): mcp.Pair {
  const at = text.indexOf(separator)
  if (at < 0) throw new Usage(`${text}: write ${form}`)
  return [text.slice(0, at), text.slice(at + 1)]
}

export async function remove(c: Context, { words: [name] }: Words): Promise<void> {
  const server = await store().remove(find(name!).id)
  c.say(`Removed ${server.name}.`)
}

/** For one agent or workspace, else for every agent. */
export function setEnabled(c: Context, a: Words & { agent: string | null; workspace: string | null }, on: boolean): void {
  const { id, name } = find(a.words[0]!)
  const agent = a.agent === null ? null : agentKey(a.agent)
  if (agent !== null) store().setAgent(id, agent, on)
  if (a.workspace !== null) store().setWorkspace(id, mcp.workspaceKey(canonical(pathOf(a.workspace))), on)
  if (agent === null && a.workspace === null) store().setAllAgents(id, on)
  c.say(`Turned ${on ? 'on' : 'off'} ${name}. New agent sessions follow it.`)
}

function agentKey(name: string): string {
  const kind = AgentKind.fromId(name)
  const key = kind && mcp.agentKey(kind)
  if (!key) throw new Error(`Cosmo hands MCP servers to ${mcp.agents().join(', ')} only`)
  return key
}

/** Lists the servers in the agents' own configs, or copies one into Cosmo. */
export async function import_(c: Context, { words: [name] }: Words): Promise<void> {
  const configs = await import('../core/mcp/agent_configs')
  const found = await configs.discover(configs.Homes.user(), store())
  if (name !== undefined) {
    const row = found.find((r) => r.name.toLowerCase() === name.toLowerCase())
    if (!row) throw new Error(`no server named ${name} in your agents' configs`)
    c.say(`Copied ${(await configs.copy(store(), row)).name} into Cosmo; your agents keep their own copy.`)
    return
  }
  if (found.length === 0) c.say("Your agents' own configs have no servers Cosmo doesn't already have.")
  for (const row of found) c.say(`${pad(row.name, 20)} ${row.detail}  (in ${row.agents.map(configs.agentLabel).join(', ')})`)
}

interface Serving {
  workspace: string | null
  run: string | null
  noTasks: boolean
  leads: boolean
  noProject: boolean
  access: string | null
}

/** Cosmo's own MCP server. Flags (what Cosmo writes into an agent's config) go before the variables of a Cosmo terminal. */
export async function serve(_: Context, a: Serving): Promise<void> {
  const { Access, Serve } = await import('../core/mcp/server')
  const access = Access.parse(a.access ?? 'full')
  if (!access) throw new Usage(`unknown access \`${a.access}\`: full or plan`)
  const given = (flag: string | null, variable: string): string | null => [flag, process.env[variable]].find((v) => v?.trim()) ?? null
  const workspace = given(a.workspace, 'COSMO_WORKSPACE')
  const root = workspace === null ? findWorkspace(process.cwd()) : folderOf(workspace)
  const session = given(a.run, 'COSMO_RUN_ID')
  // The commands behind the tool `app` read who asks where a terminal of Cosmo has it.
  process.env.COSMO_WORKSPACE = root
  if (session !== null) process.env.COSMO_RUN_ID = session
  // One that was handed a piece of work does that, and pays for no more tools than it needs.
  const more = a.noTasks ? [] : [(await import('./agent_tool')).APP_TOOL]
  await new Serve(root, session, access, { tasks: session !== null && !a.noTasks && (a.leads ? 'first' : true), project: session !== null && !a.noProject }, more).run()
}

/** The bridge through which agents start a command server that has saved values. */
export async function run(_: Context, { words: [id] }: Words): Promise<void> {
  const bridge = await import('../core/mcp/bridge')
  const code = await bridge.run(store(), id!)
  if (code !== 0) throw new Exit(code)
}
