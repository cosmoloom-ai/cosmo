import path from 'node:path'
import { tokenize } from '../../core/editor_settings'
import { agents, type Draft, McpServer, McpStore, type Pair, Workspaces, workspaceKey } from '../../core/mcp'
import { agentLabel, copy, discover, type Discovered, Homes, moveTo, repoServers } from '../../core/mcp/agent_configs'
import { CATALOG, Entry, title } from '../../core/mcp/catalog'
import { parse } from '../../core/mcp/paste'
import { AgentKind, detect } from '../../core/providers'
import { Emitter } from '../../core/util/emitter'
import type { FoundServer, McpCheck, McpFound, McpInfo, McpList } from '../../shared/mcp'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { checkServer } from '../mcp_check'
import { text } from '../text'

/** The MCP servers every new agent session gets, and those the agents have on their own. */
export const mcpFeature = ({ agents: present, settings, workspaces }: App) => {
  const store = McpStore.user()
  const changes = new Emitter<{ change: void }>()
  const changed = <T>(result: T): T => {
    changes.emit('change')
    return result
  }
  /** By key; a project that is only named by a server counts, too. */
  const projects = (servers: readonly McpServer[]): Map<string, string> => {
    const known = [...workspaces.all().map(({ root }) => root), ...settings.get().recent, ...servers.flatMap((server) => server.workspaces.except)]
    return new Map(known.map((root) => [workspaceKey(root), path.basename(root)]))
  }
  const list = (): McpList => {
    const servers = store.list()
    const known = projects(servers)
    return { agents: agents().filter(detect.installed).map((kind) => ({ key: AgentKind.id(kind), name: AgentKind.label(kind) })), servers: servers.map((server) => about(server, known)) }
  }
  /** Read again for every use: the agents change their files themselves. */
  const found = async (key: string): Promise<Discovered> => {
    const row = (await discover(Homes.user(), store)).find((one) => one.key === key)
    if (!row) throw new Error(text('mcp.found_gone'))
    return row
  }
  const known = (id: string): McpServer => {
    const server = store.get(id)
    if (!server) throw new Error(text('mcp.gone'))
    return server
  }
  const add = async (draft: Draft): Promise<string> => (await store.add({ ...draft, name: store.freeName(draft.name) })).id
  return {
    call: {
      /** One of the servers Cosmo offers; `token` for those that want one. Returns its id. */
      async addOffered(id: string, token: string | null): Promise<string> {
        const entry = CATALOG.find((one) => one.id === id)!
        const draft = Entry.draft(entry)
        if (entry.token_header && draft.kind.kind === 'http') draft.kind.headers = [[entry.token_header[0], entry.token_header[1] + (token ?? '').trim()]]
        return changed(await add(draft))
      },
      /** A URL, a command line, a block of JSON or an agent's own command to add one. Returns their ids. */
      async addText(pasted: string): Promise<string[]> {
        const ids: string[] = []
        try {
          for (const draft of parse(pasted)) ids.push(await add(draft))
        } finally {
          changed(null)
        }
        return ids
      },
      /** `line`: the URL or the command line, returned as it is written from now on. An empty value keeps the saved one. */
      async save(id: string, name: string, line: string, values: Pair[]): Promise<string> {
        const http = known(id).transport === 'http'
        const [command = '', ...args] = http ? [] : tokenize(line)
        return McpServer.detail(changed(await store.update(id, { name: name.trim(), kind: http ? { kind: 'http', url: line, headers: values } : { kind: 'command', command, args, env: values } })))
      },
      async remove(id: string): Promise<void> {
        changed(await store.remove(id))
      },
      setAgent: (id: string, agent: string, on: boolean): void => void changed(store.setAgent(id, agent, on)),
      setProject: (id: string, key: string, on: boolean): void => void changed(store.setWorkspace(id, key, on)),
      setLater: (id: string, on: boolean): void => void changed(store.setLater(id, on, [...projects(store.list()).keys()])),
      /** Greets it, which starts a server that is a command. */
      check: (id: string): Promise<McpCheck> => checkServer(known(id)),
      async copyFound(key: string): Promise<void> {
        changed(await copy(store, await found(key)))
      },
      /** Takes it out of the agents' files, too; each is kept as `.bak`. */
      async moveFound(key: string): Promise<void> {
        const row = await found(key)
        try {
          await moveTo(store, row)
        } finally {
          changed(null)
        }
      },
      /** Reads the agents' files again. */
      lookAgain: (): void => changed(undefined)
    },
    live: {
      list: snapshot<'all', McpList>(list, (_key, tell) => {
        const stops = [changes.on('change', tell), workspaces.on('change', tell), present.on('change', tell)]
        return () => stops.forEach((stop) => stop())
      }),
      /** By project; `''` without one. */
      found: snapshot<string, McpFound>(async (root) => {
        const [mine, project] = await Promise.all([discover(Homes.user(), store), root ? repoServers(root) : []])
        return { agents: mine.map(asFound), project: project.map(asFound) }
      }, (_root, tell) => changes.on('change', tell))
    }
  }
}

function about(server: McpServer, projects: ReadonlyMap<string, string>): McpInfo {
  return {
    id: server.id, name: server.name, title: title(server.name), http: McpServer.isHttp(server), line: McpServer.detail(server), values: McpServer.savedKeys(server), off: agents().filter((kind) => !McpServer.isOnForAgent(server, kind)),
    projects: [...projects].map(([key, name]) => ({ key, name, on: Workspaces.isOn(server.workspaces, key) })), later: server.workspaces.default_on, missing: McpServer.problem(server) !== null
  }
}

/** Without the secrets that are in the agents' files. */
const asFound = ({ key, name, detail, agents: has, removes_from, project_names }: Discovered): FoundServer => ({ key, title: title(name), line: detail, agents: has.map(agentLabel), leaves: removes_from.map(agentLabel), folders: project_names.map((folder) => path.basename(folder)) })
