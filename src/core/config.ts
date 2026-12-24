import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './config/dir'
import { ProviderSettings } from './config/provider_settings'
import * as secrets from './config/secrets'
import { lenient, noteWarnings, type Readers } from './config/settings_file'
import * as home from './home'
import { SYSTEM } from './i18n'
import * as keybindings from './keybindings'
import { agentKinds, isAgent, isGone, specOf } from './providers/specs'
import type { AgentKind } from './providers/types'
import type { Seat } from './seat'
import { Team } from './teams'
import { isCommand } from '../shared/shortcuts'
import { updateJsonFields } from './store'
import { bool, list, num, oneOf, str } from './util/fields'
import { comparable } from './util/paths'

export * as live_runs from './config/live_runs'
export { ProviderSettings } from './config/provider_settings'
export * as secrets from './config/secrets'
export { lenient, noteWarnings, takeWarnings, type Readers } from './config/settings_file'
export * as workspace_trust from './config/workspace_trust'

/** The user's settings, outside any workspace: `config.json` in Cosmo's settings folder. API keys are in the keychain. */

const THEMES = ['light', 'dark', 'system'] as const
export type ThemePref = (typeof THEMES)[number]

export interface AppConfig {
  theme: ThemePref
  locale: string
  /** Workspaces opened last, newest first. */
  recent: string[]
  /** Every known agent. */
  providers: ProviderSettings[]
  /** Used whenever nothing else is chosen: new chats, worktree runs. */
  default_agent: AgentKind
  /** The user picked it. Until then one-shot jobs ask instead of taking the initial one. */
  default_agent_chosen: boolean
  /** Where new worktrees go (`<dir>/<repo>-<hash>/<branch>`); null: `~/.cosmo/worktrees`. */
  worktree_dir: string | null
  /** How long an agent's permission request waits for an answer in Cosmo before the agent shows its own prompt. 0: never. */
  permission_hold_secs: number
  /** Tell an agent that the folder it starts in is trusted (only in workspaces the user trusted), so its question about that cannot take a message as its answer. */
  trust_workspaces: boolean
  /** Minutes a finished agent nobody looks at stays before it is stopped (opening it resumes it). 0: never. */
  hibernate_after_mins: number
  /** Go on by itself when a usage limit an agent stopped on resets. */
  auto_continue_after_limit: boolean
  /** Tokens an agent may use for a piece of work it was handed; 0: no limit. */
  helper_max_tokens: number
  /** Work of a helper that stopped on a usage limit goes on with another installed agent. */
  pass_on_after_limit: boolean
  /** Agents and terminals live in the background core and outlast the window. */
  keep_running_in_background: boolean
  /** Agents that were running when Cosmo stopped resume on the next start. */
  resume_agents_on_restore: boolean
  /** Of these, one that was cut off in the middle of a turn finishes it, after a look at what it had done already. */
  continue_cut_turns: boolean
  /** Terminals that start again show the output they had; off by default, as it can hold secrets. */
  terminal_history: boolean
  /** Give every agent session Cosmo's own MCP server. */
  cosmo_mcp_server: boolean
  /** Read the code of a project and tell new sessions where to begin, and what was done and decided before. */
  project_context: boolean
  /** When all parts of a divided task are done, Cosmo runs the tests of the project itself and tells the lead only what fails. */
  run_checks: boolean
  /** Start agents without the built-in tools that Cosmo has its own way for, or that do nothing here: every request pays for them. */
  lean_start: boolean
  /** Whom a task can be divided among. */
  teams: Team[]
}

const flag = (raw: unknown): boolean => bool(raw)
const text = (raw: unknown): string => str(raw)

function count(raw: unknown): number {
  const n = num(raw)
  if (!Number.isInteger(n) || n < 0) throw new Error(`expected a whole number, found ${n}`)
  return n
}

const READERS: Readers<AppConfig> = {
  theme: (raw) => oneOf(raw, THEMES),
  locale: text,
  recent: (raw) => list(raw, text),
  providers: readProviders,
  default_agent: (raw) => (isAgent(raw) ? raw : 'claude_code'),
  default_agent_chosen: flag,
  worktree_dir: (raw) => (raw === null ? null : str(raw)),
  permission_hold_secs: count,
  trust_workspaces: flag,
  hibernate_after_mins: count,
  auto_continue_after_limit: flag,
  helper_max_tokens: count,
  pass_on_after_limit: flag,
  keep_running_in_background: flag,
  resume_agents_on_restore: flag,
  continue_cut_turns: flag,
  terminal_history: flag,
  cosmo_mcp_server: flag,
  project_context: flag,
  run_checks: flag,
  lean_start: flag,
  teams: (raw) => list(raw, Team.from)
}

/** The saved agents, then the ones they do not name. */
function readProviders(raw: unknown): ProviderSettings[] {
  const byKind = new Map<AgentKind, ProviderSettings>()
  for (const saved of list(raw, ProviderSettings.from)) if (saved && !byKind.has(saved.kind)) byKind.set(saved.kind, saved)
  for (const kind of agentKinds()) if (!byKind.has(kind)) byKind.set(kind, ProviderSettings.default(kind))
  return [...byKind.values()]
}

/** Agents only a newer Cosmo knows stay in the file when the others are written. */
function withUnknownAgents(fields: Record<string, unknown>, saved: unknown): Record<string, unknown> {
  if (!fields.providers || !Array.isArray(saved)) return fields
  const unknown = saved.filter((one) => typeof one?.kind === 'string' && !isAgent(one.kind))
  return { ...fields, providers: [...(fields.providers as unknown[]), ...unknown] }
}

const file = (): string => path.join(configDir(), 'config.json')
const RECENT_KEPT = 8

export const AppConfig = {
  /** Cosmo's settings folder; `COSMO_CONFIG_DIR` names another. */
  dir: configDir,

  default: (): AppConfig => ({
    theme: 'dark',
    locale: SYSTEM,
    recent: [],
    providers: readProviders([]),
    default_agent: 'claude_code',
    default_agent_chosen: false,
    worktree_dir: null,
    permission_hold_secs: 90,
    trust_workspaces: true,
    hibernate_after_mins: 30,
    auto_continue_after_limit: true,
    helper_max_tokens: 0,
    pass_on_after_limit: true,
    keep_running_in_background: true,
    resume_agents_on_restore: true,
    continue_cut_turns: false,
    terminal_history: false,
    cosmo_mcp_server: true,
    project_context: true,
    run_checks: true,
    lean_start: true,
    teams: []
  }),

  /** The saved settings; what is wrong in them is noted for `takeWarnings`. */
  load(): AppConfig {
    const { value, warnings } = readSettings()
    noteWarnings(warnings)
    onDisk.set(value, fieldsOf(value))
    return value
  },

  /**
   * Save what changed in `cfg` since it was loaded or saved last, and leave the rest of the file as it is: another Cosmo may
   * have changed it meanwhile, and a newer one may know more. When this throws, the next save writes it.
   */
  save(cfg: AppConfig): void {
    const [before, now] = [onDisk.get(cfg), fieldsOf(cfg)]
    const changed = Object.entries(AppConfig.toJson(cfg)).filter(([name]) => now.get(name) !== before?.get(name))
    if (changed.length > 0) updateJsonFields(file(), (saved) => withUnknownAgents(Object.fromEntries(changed), saved.providers))
    onDisk.set(cfg, now)
  },

  /** As it is saved. */
  toJson: (cfg: AppConfig): object => ({ ...cfg, providers: cfg.providers.map(ProviderSettings.toJson) }),

  /** Put `folder` first in the recent folders. Returns whether the list changed. */
  touchRecent(cfg: AppConfig, folder: string): boolean {
    const key = comparable(folder).toLowerCase()
    const next = [folder, ...cfg.recent.filter((p) => comparable(p).toLowerCase() !== key)].slice(0, RECENT_KEPT)
    const changed = next.join('\0') !== cfg.recent.join('\0')
    cfg.recent = next
    return changed
  },

  /** The folder new worktrees go in. */
  worktreeBase: (cfg: AppConfig): string => cfg.worktree_dir ?? path.join(home.dir(), '.cosmo', 'worktrees'),

  /** The agent's settings to change. */
  providerMut(cfg: AppConfig, kind: AgentKind): ProviderSettings {
    const known = cfg.providers.find((p) => p.kind === kind)
    if (known) return known
    // The user added it after the settings were read. One that was taken off the list leaves nothing behind.
    const added = ProviderSettings.default(kind)
    if (!isGone(kind)) cfg.providers.push(added)
    return added
  },

  /** The agent's settings to run it with: Codex and aider also run on the local Ollama's models. */
  provider(cfg: AppConfig, kind: AgentKind): ProviderSettings {
    const settings = { ...AppConfig.providerMut(cfg, kind) }
    const local = kind === 'codex' || kind === 'aider' ? AppConfig.providerMut(cfg, 'ollama') : null
    if (!local || local.disabled) return settings
    return { ...settings, ollama_port: local.ollama_port, local_tags: local.listed?.models.map((model) => model.id) ?? [] }
  },

  /** The default agent on its default model, effort and permission. */
  defaultSeat: (cfg: AppConfig): Seat => AppConfig.seatOf(cfg, cfg.default_agent),

  /** An agent on its default model, effort and permission. */
  seatOf(cfg: AppConfig, agent: AgentKind): Seat {
    const p = AppConfig.provider(cfg, agent)
    return { agent: p.kind, model: p.default_model, effort: p.default_effort, permission: p.default_permission }
  },

  /** The seat with what it leaves open filled in from its agent's defaults. */
  resolve(cfg: AppConfig, seat: Seat): Seat {
    const p = AppConfig.providerMut(cfg, seat.agent)
    return {
      ...seat,
      model: seat.model.trim() && seat.model !== 'default' ? seat.model : p.default_model,
      effort: seat.effort === 'default' ? p.default_effort : seat.effort,
      permission: seat.permission === 'inherit' ? p.default_permission : seat.permission
    }
  },

  /**
   * The agent of one-shot jobs (commit messages, the words of a pull request): the default one, as the settings show it. One the user
   * chose is never replaced; while none was chosen, the first that is on this computer (`here`) and in use stands in for one that is not.
   */
  oneshotAgent(cfg: AppConfig, here: readonly AgentKind[]): AgentKind {
    const usable = here.filter((kind) => !AppConfig.providerMut(cfg, kind).disabled)
    return cfg.default_agent_chosen || usable.includes(cfg.default_agent) ? cfg.default_agent : (usable[0] ?? cfg.default_agent)
  },

  /** The agent answers through its vendor's API with a key the user gave: no CLI needed. */
  answersByKey: async (cfg: AppConfig, kind: AgentKind): Promise<boolean> =>
    AppConfig.providerMut(cfg, kind).auth === 'api_key' && specOf(kind).api !== null && (await secrets.get(kind)) !== null
}

/** What the file has of settings in use: each field as JSON. */
const onDisk = new WeakMap<AppConfig, ReadonlyMap<string, string>>()
const fieldsOf = (cfg: AppConfig): Map<string, string> => new Map(Object.entries(AppConfig.toJson(cfg)).map(([name, value]) => [name, JSON.stringify(value)]))

function readSettings(): { value: AppConfig; warnings: string[] } {
  // Older files name the default agent `planner`.
  const defaults = { ...AppConfig.default(), default_agent: null as AgentKind | null, planner: null as AgentKind | null }
  const { value, warnings } = lenient(file(), defaults, { ...READERS, planner: READERS.default_agent })
  const { planner, ...cfg } = value
  return { value: { ...cfg, default_agent: cfg.default_agent ?? planner ?? 'claude_code' }, warnings }
}

/** What is wrong in the settings files, for `cosmo config check`. Changes nothing, not even a damaged file. */
export function checkFiles(): string[] {
  const names = fs.existsSync(configDir()) ? fs.readdirSync(configDir()).filter((name) => name.endsWith('.json') && name !== keybindings.FILE) : []
  const damaged = names.filter((name) => !isJson(path.join(configDir(), name)))
  const warnings = damaged.includes('config.json') ? [] : readSettings().warnings
  return [...damaged.map((name) => `${name} is not valid JSON`), ...warnings, ...keybindings.load(isCommand).diagnostics.map(({ message }) => message)]
}

function isJson(settings: string): boolean {
  try {
    const text = fs.readFileSync(settings, 'utf8').replace(/^\uFEFF/, '')
    if (text.trim()) JSON.parse(text)
    return true
  } catch {
    return false
  }
}
