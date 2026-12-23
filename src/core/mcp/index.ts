import path from 'node:path'
import { AppConfig } from '../config'
import { newId } from '../model'
import { AgentKind } from '../providers'
import { readJson, updateJson } from '../store'
import { fields, list } from '../util/fields'
import { Draft, McpServer, nameWithSuffix, Saved, Workspaces, workspaceKey } from './model'
import * as vault from './vault'

export { cleanName, Draft, McpServer, mergeKey, quoteWord, Saved, validName, Workspaces, workspaceKey } from './model'
export type { DraftKind, Endpoint, Pair, Problem } from './model'
export { vault }

/**
 * MCP servers (Settings → MCP servers): one list per computer, set up once and handed to every new agent session (`launch`).
 * The list holds only the names of secret values; the values are in the OS keychain (`vault`), and no agent config or command line
 * ever carries them.
 */

/** The agents Cosmo hands its servers to at launch, in Settings' order. Other agents read only their own MCP files. */
export const AGENT_KEYS = ['claude_code', 'codex', 'opencode', 'copilot', 'amp'] as const
export type AgentKey = (typeof AGENT_KEYS)[number]

/** Agents that follow the switch of the one they are a variant of. */
const VARIANTS: Record<string, AgentKey> = { claude_agent_teams: 'claude_code', opencode2: 'opencode' }

/** The switch an agent's sessions follow; `null` for an agent that takes no servers from Cosmo. */
export function agentKey(kind: AgentKind): AgentKey | null {
  const id = AgentKind.id(kind)
  return VARIANTS[id] ?? AGENT_KEYS.find((key) => key === id) ?? null
}

/** The agents with a switch, as catalogue entries. */
export const agents = (): AgentKind[] => AGENT_KEYS.map((key) => AgentKind.fromId(key)).filter((kind) => kind !== null)

/** The entries stay as they were read: one a newer Cosmo wrote is kept, not dropped. */
interface ListFile {
  servers: unknown[]
}

const ListFile = {
  from(raw: unknown): ListFile {
    const file = fields(raw)
    return { ...file, servers: list(file.servers, (server) => server) }
  },
}

const gone = () => new Error('this server is no longer in the list')
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** This computer's list: `mcp-servers.json` in Cosmo's config folder. */
export class McpStore {
  private constructor(private readonly dir: string) {}

  static user = (): McpStore => new McpStore(AppConfig.dir())
  static at = (dir: string): McpStore => new McpStore(dir)

  file = (): string => path.join(this.dir, 'mcp-servers.json')

  list = (): McpServer[] => readJson(this.file(), ListFile.from).servers.map(McpServer.from).filter((s) => s !== null)

  /** A server by id, else by name (any case). */
  get(idOrName: string): McpServer | null {
    const all = this.list()
    return all.find((s) => s.id === idOrName) ?? all.find((s) => sameName(s.name, idOrName)) ?? null
  }

  /** `name` when no server has it, else `name-2`, `name-3`… */
  freeName(name: string): string {
    const taken = new Set(this.list().map((s) => s.name.toLowerCase()))
    let free = name
    for (let n = 2; taken.has(free.toLowerCase()); n++) free = nameWithSuffix(name, `-${n}`)
    return free
  }

  /** Adds with its switches set (an import keeps an agent's choices). The values reach the keychain before the list names them. */
  async add(draft: Draft, agentsOff: string[] = [], workspaces = Workspaces.default()): Promise<McpServer> {
    Draft.validate(draft)
    this.refuseTakenName(draft.name, null)
    const server: McpServer = { id: newId('mcp'), name: draft.name, ...Draft.endpoint(draft), agents_off: agentsOff, workspaces }
    await this.storeValues(server.id, Draft.values(draft), Saved.default(), () => {
      updateJson(this.file(), ListFile.from, (file) => {
        this.refuseTakenName(draft.name, null, file)
        file.servers.push(McpServer.toJson(server))
      })
    })
    return server
  }

  /** Saves an edit of a server's name and endpoint. A value left empty for a name that has one keeps it. */
  async update(id: string, draft: Draft): Promise<McpServer> {
    Draft.validate(draft)
    const current = this.list().find((s) => s.id === id)
    if (!current) throw gone()
    this.refuseTakenName(draft.name, id)
    const old = McpServer.savedKeys(current).length ? await vault.get(id) : Saved.default()
    return this.storeValues(id, Saved.keepingBlanksFrom(Draft.values(draft), old), old, () =>
      this.change(id, ({ agents_off, workspaces }) => ({ id, name: draft.name, ...Draft.endpoint(draft), agents_off, workspaces })),
    )
  }

  /** Removes a server and its secret values. */
  async remove(id: string): Promise<McpServer> {
    const removed = updateJson(this.file(), ListFile.from, (file) => {
      const at = this.position(file, id)
      return McpServer.from(file.servers.splice(at, 1)[0])!
    })
    await vault.delete_(id)
    return removed
  }

  setAgent = (id: string, agent: string, on: boolean): McpServer =>
    this.change(id, (s) => {
      const others = s.agents_off.filter((a) => a !== agent)
      return { ...s, agents_off: on ? others : [...others, agent] }
    })

  setAllAgents = (id: string, on: boolean): McpServer => this.change(id, (s) => ({ ...s, agents_off: on ? [] : [...AGENT_KEYS] }))

  /** One workspace's checkbox. */
  setWorkspace = (id: string, key: string, on: boolean): McpServer => this.change(id, (s) => ({ ...s, workspaces: Workspaces.with(s.workspaces, key, on) }))

  /** The default for workspaces added later; `known` keep what they have. */
  setLater = (id: string, later: boolean, known: string[]): McpServer =>
    this.change(id, (s) => ({ ...s, workspaces: Workspaces.withLater(s.workspaces, later, known) }))

  /** The servers `agent` gets in the workspace at `root` (`null`: no workspace), in list order. */
  forLaunch(agent: string, root: string | null): McpServer[] {
    const key = root === null ? null : workspaceKey(root)
    return this.list().filter((s) => McpServer.isOnFor(s, agent, key))
  }

  /** Changes one server under the file's lock. */
  private change(id: string, edit: (server: McpServer) => McpServer): McpServer {
    return updateJson(this.file(), ListFile.from, (file) => {
      const at = this.position(file, id)
      const changed = edit(McpServer.from(file.servers[at])!)
      this.refuseTakenName(changed.name, id, file)
      file.servers[at] = McpServer.toJson(changed, file.servers[at])
      return changed
    })
  }

  private position(file: ListFile, id: string): number {
    const at = file.servers.findIndex((raw) => McpServer.from(raw)?.id === id)
    if (at < 0) throw gone()
    return at
  }

  private refuseTakenName(name: string, except: string | null, file?: ListFile) {
    const all = file ? file.servers.map(McpServer.from).filter((s) => s !== null) : this.list()
    if (all.some((s) => s.id !== except && sameName(s.name, name))) throw new Error(`there is already a server named ${name}`)
  }

  /** Puts `values` in the keychain, then runs `write`; `old` is put back when that fails. */
  private async storeValues<T>(id: string, values: Saved, old: Saved, write: () => T): Promise<T> {
    const changed = JSON.stringify(values) !== JSON.stringify(old)
    if (changed) await vault.set(id, values)
    try {
      return write()
    } catch (e) {
      if (changed) await vault.set(id, old)
      throw e
    }
  }
}
