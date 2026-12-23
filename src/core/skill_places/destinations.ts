import fs from 'node:fs/promises'
import path from 'node:path'
import * as home from '../home'
import { which } from '../process'
import { AgentKind } from '../providers'
import { ancestors } from '../util/paths'

/** The skills of one project, or those for every project on this computer. */
export type Scope = 'project' | 'global'

/** A folder skills go into, and the agents that read it. */
export interface Destination {
  root: string
  /** Their names, as shown. */
  agents: string[]
  /** `.agents/skills`, which most agents read: it holds the real copies. */
  shared: boolean
}

/** An agent with a folder of its own: its skills are in `skills` under these, from the home folder and from the project. */
interface OwnFolder {
  global: string
  /** null: in a project it reads the shared folder. */
  project: string | null
  /** The variable that moves the global one. */
  variable?: string
}

const same = (folder: string, variable?: string): OwnFolder => ({ global: folder, project: folder, variable })

/** By catalogue id. */
const OWN_FOLDERS: Record<string, OwnFolder> = {
  claude: same('.claude', 'CLAUDE_CONFIG_DIR'),
  'claude-agent-teams': same('.claude', 'CLAUDE_CONFIG_DIR'),
  cursor: { global: '.cursor', project: null },
  droid: same('.factory'),
  continue: same('.continue'),
  trae: { global: '.trae-cn', project: '.trae' },
  grok: same('.grok', 'GROK_HOME'),
  aug: same('.augment'),
  zcode: { global: '.zcode', project: null },
  codebuddy: same('.codebuddy'),
  kiro: same('.kiro', 'KIRO_HOME'),
  antigravity: { global: '.gemini/config', project: null },
  openclaude: same('.openclaude', 'OPENCLAUDE_CONFIG_DIR'),
}

/** The agents that read the shared folder everywhere. One in neither list (Aider, Hermes…) reads no skills. */
const SHARED_READERS = new Set(
  (
    'codex gemini muse autohand goose crush command-code mistral-vibe qwen-code rovo openclaw devin opencode pi amp kilo cline kimi copilot opencode2 ' +
    'mimo-code minimax-code omp prime-agent qoder qoder-cn codebuff freebuff ante jcode dsh'
  ).split(' '),
)

/**
 * Where skills go, the shared folder first. An agent's own folder counts in a project when the project has it (Claude Code's always: it is
 * the default agent), and on this computer when the agent is installed or its folder is there. A folder that is a link to one before it is
 * the same place, and is not listed again.
 */
export async function destinations(scope: Scope, base: string): Promise<Destination[]> {
  const shared: Destination = { root: path.join(base, '.agents', 'skills'), agents: [], shared: true }
  const places = new Map([[await realPlace(shared.root), shared]])
  for (const kind of AgentKind.all()) {
    const root = await folderOf(kind, scope, base, shared.root)
    if (root === null) continue
    const place = await realPlace(root)
    const destination = places.get(place) ?? { root, agents: [], shared: false }
    destination.agents.push(AgentKind.label(kind))
    places.set(place, destination)
  }
  return [...places.values()]
}

/** The folder `kind` reads; null when it reads none, or is not used here. */
async function folderOf(kind: AgentKind, scope: Scope, base: string, shared: string): Promise<string | null> {
  const { catalog_id, command } = AgentKind.spec(kind)
  const own = OWN_FOLDERS[catalog_id]
  if (scope === 'project') {
    if (!own?.project) return own || SHARED_READERS.has(catalog_id) ? shared : null
    const folder = path.join(base, own.project)
    return own.project === '.claude' || (await isFolder(folder)) ? path.join(folder, 'skills') : null
  }
  if (!own) return SHARED_READERS.has(catalog_id) && which(command) ? shared : null
  // The variables name folders of the real home: a moved one (tests) has nothing to do with them.
  const moved = own.variable && !home.isRedirected() ? process.env[own.variable]?.trim() : undefined
  const folder = moved || path.join(base, own.global)
  return which(command) || (await isFolder(folder)) ? path.join(folder, 'skills') : null
}

const isFolder = async (folder: string): Promise<boolean> => (await fs.stat(folder).catch(() => null))?.isDirectory() ?? false

/** `folder` with the links on the way resolved, also when its last parts are not there yet. */
async function realPlace(folder: string): Promise<string> {
  for (const up of ancestors(folder)) {
    const real = await fs.realpath(up).catch(() => null)
    if (real !== null) return path.join(real, path.relative(up, folder))
  }
  return folder
}
