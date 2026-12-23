import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse as parseToml } from 'smol-toml'
import * as home from '../home'
import { AgentKind } from '../providers'
import { logWarn, replaceUnchanged } from '../store'
import { removeKey } from '../toml_edit'
import { reason } from '../util/paths'
import { type Entry, readEntry, type Spelling } from './entries'
import { AGENT_KEYS, Draft, McpServer, type McpStore, mergeKey, Workspaces, workspaceKey } from './index'
import { jsonWithout } from './json_cut'

/**
 * MCP servers already set up in the agents' own config files ("In your agents"): read, merged across agents into one row per server,
 * and brought into Cosmo's list by Copy (the agents keep theirs) or Move (taken out of the agents that get Cosmo's list, each edited
 * file backed up to `<file>.bak` first). A repository's own files are listed read-only.
 *
 * Reading never writes; only Move, on the user's click, edits a file. An entry Cosmo cannot hand on faithfully (SSE, a `${VAR}` value,
 * tool filters, OAuth client settings and other keys it does not know) is left out, so it stays with its agent.
 */

// ---- where the agents keep them --------------------------------------------------

/** The agent a file belongs to: a Cosmo agent id, or `gemini` (Gemini CLI, read but not run by Cosmo). */
export type AgentId = string

export type Format = 'json' | 'toml'

/** A config file an agent reads servers from. */
export interface Location {
  agent: AgentId
  path: string
  format: Format
  /** A repository's own file: the team's, never changed by Cosmo. */
  project: boolean
}

/** The home folder and the environment the files are found from. */
export interface Homes {
  home: string
  env: Record<string, string | undefined>
}

export const Homes = {
  // The variables name folders of the real home: a moved one (tests) has nothing to do with them.
  user: (): Homes => ({ home: home.dir(), env: home.isRedirected() ? {} : process.env }),
}

type Doc = Record<string, unknown>

/** An object of server entries inside a file. */
interface Section {
  path: string[]
  spelling: Spelling
  /** The folder its servers are limited to. */
  folder?: string
  /** Names the agent has switched off. */
  switched_off?: string[]
  /** Names Cosmo leaves with the agent. */
  left_alone?: string[]
}

/** How one agent keeps its servers. */
interface AgentFiles {
  agent: AgentId
  format: Format
  /** Its user-level files. `at(variable, …fallback)` is the folder a variable names, else the fallback under the home folder. */
  user(at: (variable: string | null, ...fallback: string[]) => string, h: Homes): string[]
  /** Its files in a repository. */
  project: string[]
  sections(doc: Doc, project: boolean): Section[]
}

const isDoc = (v: unknown): v is Doc => typeof v === 'object' && v !== null && !Array.isArray(v)
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : [])
const valueAt = (doc: unknown, keys: string[]): unknown => keys.reduce<unknown>((v, key) => (isDoc(v) && Object.hasOwn(v, key) ? v[key] : undefined), doc)

const underKey = (key: string, spelling: Spelling) => (): Section[] => [{ path: [key], spelling }]
const mcpServers = underKey('mcpServers', 'mcp_servers')

/** Claude Code's user file also keeps servers per folder, with the names switched off there. */
function claudeSections(doc: Doc, project: boolean): Section[] {
  const folders = project || !isDoc(doc.projects) ? [] : Object.entries(doc.projects)
  const perFolder = folders.map(([folder, settings]): Section => ({
    path: ['projects', folder, 'mcpServers'],
    spelling: 'mcp_servers',
    folder,
    switched_off: names(valueAt(settings, ['disabledMcpServers'])),
  }))
  return [...mcpServers(), ...perFolder]
}

/** Newer OpenCode files nest the servers under `mcp.servers`. */
function openCodeSections(doc: Doc): Section[] {
  const nested = valueAt(doc, ['mcp', 'servers'])
  return [{ path: isDoc(nested) && typeof nested.type !== 'string' ? ['mcp', 'servers'] : ['mcp'], spelling: 'open_code' }]
}

/** Grok keeps per-server tool limits apart from the entry; such a server is not carried. */
const grokSections = (doc: Doc): Section[] => [
  {
    path: ['mcp_servers'],
    spelling: 'grok_toml',
    switched_off: names(doc.disabled_mcp_servers),
    left_alone: isDoc(doc.disabled_mcp_tools) ? Object.keys(doc.disabled_mcp_tools) : [],
  },
]

/** The documented places, in the order merged rows name the agents. */
const AGENT_FILES: AgentFiles[] = [
  {
    agent: 'claude_code',
    format: 'json',
    user: (at, h) => {
      const older = at(null, '.claude', '.config.json')
      if (h.env.CLAUDE_CONFIG_DIR?.trim()) return [path.join(at('CLAUDE_CONFIG_DIR'), '.claude.json')]
      return [existsSync(older) ? older : at(null, '.claude.json')]
    },
    project: ['.mcp.json'],
    sections: claudeSections,
  },
  {
    agent: 'codex',
    format: 'toml',
    user: (at) => [path.join(at('CODEX_HOME', '.codex'), 'config.toml')],
    project: ['.codex/config.toml'],
    sections: underKey('mcp_servers', 'codex_toml'),
  },
  {
    agent: 'opencode',
    format: 'json',
    user: (at, h) => {
      const folder = h.env.OPENCODE_CONFIG_DIR?.trim() || path.join(at('XDG_CONFIG_HOME', '.config'), 'opencode')
      const file = h.env.OPENCODE_CONFIG?.trim()
      return [path.join(folder, 'opencode.json'), ...(file ? [file] : [])]
    },
    project: ['opencode.json', '.opencode/opencode.json'],
    sections: openCodeSections,
  },
  { agent: 'copilot', format: 'json', user: (at) => [path.join(at('COPILOT_HOME', '.copilot'), 'mcp-config.json')], project: [], sections: mcpServers },
  {
    agent: 'amp',
    format: 'json',
    user: (at) => [path.join(at('XDG_CONFIG_HOME', '.config'), 'amp', 'settings.json')],
    project: [],
    // The key has a dot in its name.
    sections: underKey('amp.mcpServers', 'mcp_servers'),
  },
  { agent: 'cursor', format: 'json', user: (at) => [path.join(at('CURSOR_CONFIG_DIR', '.cursor'), 'mcp.json')], project: ['.cursor/mcp.json'], sections: mcpServers },
  { agent: 'droid', format: 'json', user: (at) => [path.join(at('FACTORY_HOME_OVERRIDE'), '.factory', 'mcp.json')], project: ['.factory/mcp.json'], sections: mcpServers },
  { agent: 'grok', format: 'toml', user: (at) => [path.join(at('GROK_HOME', '.grok'), 'config.toml')], project: [], sections: grokSections },
  { agent: 'antigravity', format: 'json', user: (at) => [at(null, '.gemini', 'config', 'mcp_config.json')], project: [], sections: mcpServers },
  {
    agent: 'gemini',
    format: 'json',
    user: (at) => [at(null, '.gemini', 'settings.json')],
    project: ['.gemini/settings.json'],
    sections: underKey('mcpServers', 'gemini'),
  },
]

/** The agents' user-level files. */
export function userLocations(h: Homes): Location[] {
  const at = (variable: string | null, ...fallback: string[]) => (variable && h.env[variable]?.trim()) || path.join(h.home, ...fallback)
  return AGENT_FILES.flatMap(({ agent, format, user }) => [...new Set(user(at, h))].map((file) => ({ agent, path: file, format, project: false })))
}

/** A repository's own files (`.mcp.json` and the like), read-only. */
export const projectLocations = (root: string): Location[] =>
  AGENT_FILES.flatMap(({ agent, format, project }) => project.map((file) => ({ agent, path: path.join(root, file), format, project: true })))

// ---- reading ---------------------------------------------------------------------

/** An entry, and where it is. */
export interface Found {
  location: Location
  entry: Entry
  /** The entry's key path in the file. */
  key_path: string[]
  /** For Claude's servers of one folder ("local" scope): that folder. */
  project_path: string | null
}

const BOM = '\u{feff}'

function parseDoc(text: string, format: Format): Doc {
  const body = text.startsWith(BOM) ? text.slice(1) : text
  if (!body.trim()) return {}
  const doc: unknown = format === 'toml' ? parseToml(body, { integersAsBigInt: 'asNeeded' }) : JSON.parse(body)
  return isDoc(doc) ? doc : {}
}

/** The servers of `doc` that Cosmo can carry. */
function entriesOf(location: Location, doc: Doc): Found[] {
  const { sections } = AGENT_FILES.find((files) => files.agent === location.agent)!
  return sections(doc, location.project).flatMap(({ path: keys, spelling, folder, switched_off = [], left_alone = [] }) => {
    const servers = valueAt(doc, keys)
    if (!isDoc(servers)) return []
    return Object.entries(servers).flatMap(([name, raw]): Found[] => {
      const entry = left_alone.includes(name) ? null : readEntry(name, raw, spelling)
      if (!entry) return []
      const disabled = entry.disabled || switched_off.includes(name)
      return [{ location, entry: { ...entry, disabled }, key_path: [...keys, name], project_path: folder ?? null }]
    })
  })
}

/** The servers Cosmo can carry in one file (none when it is missing or does not parse). */
async function readLocation(location: Location): Promise<Found[]> {
  const text = await fs.readFile(location.path, 'utf8').catch(() => null)
  if (text === null) return []
  try {
    return entriesOf(location, parseDoc(text, location.format))
  } catch {
    logWarn(`mcp: ${location.path} doesn't parse; its servers aren't listed`)
    return []
  }
}

/** A row of "In your agents": one server, merged across agents by name and definition. */
export interface Discovered {
  key: string
  name: string
  detail: string
  http: boolean
  /** The agents that have it, in the order of their files. */
  agents: AgentId[]
  /** The agents Move takes it out of: the ones whose sessions get Cosmo's list. The others keep it. */
  removes_from: AgentId[]
  files: string[]
  /** The folders it is limited to (empty: everywhere). */
  project_names: string[]
  found: Found[]
}

const getsCosmosList = (agent: AgentId): boolean => (AGENT_KEYS as readonly string[]).includes(agent)

/** Groups entries into rows, first seen first. */
async function rowsOf(locations: Location[]): Promise<Discovered[]> {
  const found = (await Promise.all(locations.map(readLocation))).flat()
  const rows = Map.groupBy(found, ({ entry: { draft } }) => `${draft.name}\u{1}${mergeKey(Draft.endpoint(draft))}`)
  return [...rows].map(([key, all]): Discovered => {
    const { draft } = all[0]!.entry
    const agents = [...new Set(all.map((f) => f.location.agent))]
    return {
      key,
      name: draft.name,
      detail: Draft.detail(draft),
      http: draft.kind.kind === 'http',
      agents,
      removes_from: agents.filter(getsCosmosList),
      files: [...new Set(all.map((f) => f.location.path))],
      project_names: [...new Set(all.map((f) => f.project_path).filter((folder) => folder !== null))],
      found: all,
    }
  })
}

const listKey = (name: string, definition: string): string => `${name.toLowerCase()}\u{1}${definition}`

/** Servers in the agents' user configs that Cosmo's list does not have yet (same name and definition). */
export async function discover(h: Homes, store: McpStore): Promise<Discovered[]> {
  const rows = await rowsOf(userLocations(h))
  const listed = new Set(store.list().map((s) => listKey(s.name, McpServer.mergeKey(s))))
  return rows.filter((row) => !listed.has(listKey(row.name, mergeKey(Draft.endpoint(row.found[0]!.entry.draft)))))
}

/** The servers a repository's own files define (read-only). */
export const repoServers = (root: string): Promise<Discovered[]> => rowsOf(projectLocations(root))

/** An agent's name for rows (Gemini CLI is not one of Cosmo's agents). */
export function agentLabel(agent: AgentId): string {
  if (agent === 'gemini') return 'Gemini CLI'
  const kind = AgentKind.fromId(agent)
  return kind === null ? agent : AgentKind.label(kind)
}

// ---- copying and moving ----------------------------------------------------------

/**
 * Copy to Cosmo: added to the list; the agents keep theirs. A server the list already has under that name and definition is returned
 * as it is. The copy starts off for an agent whose every entry is switched off, and limited to the folders when every entry is a
 * folder's (Claude's local scope).
 */
export async function copy(store: McpStore, row: Discovered): Promise<McpServer> {
  const { draft } = row.found[0]!.entry
  const key = listKey(draft.name, mergeKey(Draft.endpoint(draft)))
  const same = store.list().find((s) => listKey(s.name, McpServer.mergeKey(s)) === key)
  if (same) return same
  const off = row.removes_from.filter((agent) => row.found.every((f) => f.location.agent !== agent || f.entry.disabled))
  const isEverywhere = row.found.some((f) => f.project_path === null)
  const workspaces = isEverywhere ? Workspaces.default() : Workspaces.only(row.project_names.map(workspaceKey))
  return store.add({ ...draft, name: store.freeName(draft.name) }, off, workspaces)
}

/**
 * Move to Cosmo: added first, then taken out of the agents in `removes_from` (each edited file backed up as `<file>.bak`); a failed
 * edit never loses the server. Returns it and the files edited.
 */
export async function moveTo(store: McpStore, row: Discovered): Promise<[McpServer, string[]]> {
  const server = await copy(store, row)
  const leaving = row.found.filter((f) => !f.location.project && row.removes_from.includes(f.location.agent))
  const edited: string[] = []
  const failures: string[] = []
  for (const [file, entries] of Map.groupBy(leaving, (f) => f.location.path)) {
    try {
      await cutEntries(file, entries)
      edited.push(file)
    } catch (e) {
      failures.push(`${file} keeps its copy: ${reason(e)}`)
    }
  }
  if (failures.length) throw new Error(failures.join('\n'))
  return [server, edited]
}

const changedMeanwhile = () => new Error("that server changed in its agent's settings")

/** An agent writes its own file often: read it again and redo the edit when it did so in between. */
const EDIT_TRIES = 3

/**
 * Takes entries out of one file; the rest of it stays as it is. A linked file (dotfiles) is changed where it really is and the link
 * stays; the new text replaces it atomically with its permissions, and only if nothing changed it since it was read.
 */
async function cutEntries(file: string, entries: Found[]) {
  for (let tries = 0; tries < EDIT_TRIES; tries++) {
    const raw = await fs.readFile(file)
    const edited = withoutEntries(raw, entries)
    await fs.copyFile(file, `${file}.bak`)
    if (replaceUnchanged(file, edited, raw)) return
  }
  throw changedMeanwhile()
}

/** The file's text without `entries`, each of which must still be what the user saw. */
function withoutEntries(raw: Buffer, entries: Found[]): string {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
  const { location } = entries[0]!
  const now = entriesOf(location, parseDoc(text, location.format))
  const bom = text.startsWith(BOM) ? BOM : ''
  let body: string | null = text.slice(bom.length)
  for (const { key_path, entry } of entries) {
    const same = now.some((f) => isDeepStrictEqual(f.key_path, key_path) && isDeepStrictEqual(f.entry.draft, entry.draft))
    body = same ? (location.format === 'toml' ? removeKey : jsonWithout)(body, key_path) : null
    if (body === null) throw changedMeanwhile()
  }
  return bom + body
}
