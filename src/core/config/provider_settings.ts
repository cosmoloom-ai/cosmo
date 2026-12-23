import { AGENTS, specOf } from '../providers/catalog'
import { AuthMode, Effort, Permission } from '../providers/choices'
import { ListedModels } from '../providers/model_entry'
import type { AgentKind } from '../providers/types'
import { bool, fields, mapOf, str, strs } from '../util/fields'

/** One agent's settings. */
export interface ProviderSettings {
  kind: AgentKind
  auth: AuthMode
  /** Executable name or full path of the agent's CLI. */
  command: string
  /** Arguments that follow in every run. */
  extra_args: string[]
  /** Models the user added; pickers offer them after the ones the CLI listed. */
  extra_models: string[]
  /** What the agent's CLI listed last. */
  listed: ListedModels | null
  /** For a run that does not pick its own. */
  default_model: string
  default_effort: Effort
  default_permission: Permission
  /** Another port of the local Ollama. */
  ollama_port: number | null
  /** The local Ollama models this agent can run on; never saved. */
  local_tags: string[]
  /** Variables for every launch, on top of Cosmo's own. */
  env: Map<string, string>
  /** Run in its own terminal, even where Cosmo could be connected to it directly. */
  in_terminal: boolean
  /** Hidden from launch menus although installed. */
  disabled: boolean
  /** Its sessions in Cosmo load the skills, commands and plugins the user gave the agent itself, and its own MCP servers. */
  own_skills: boolean
  own_servers: boolean
}

/** What older versions copied from their catalogue into every agent's settings, among the models the user added. */
const OLD_CATALOGUE_MODELS = new Set([
  'default', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'gpt-5-codex', 'gpt-5', 'gemini-2.5-pro', 'gemini-2.5-flash'
])

export const ProviderSettings = {
  /** An agent as it is before the user changes anything: the CLI's own model, effort and permission settings. */
  default: (kind: AgentKind): ProviderSettings => ({
    kind,
    auth: AuthMode.default(),
    command: specOf(kind).command,
    extra_args: [],
    extra_models: [],
    listed: null,
    default_model: 'default',
    default_effort: Effort.default(),
    default_permission: Permission.default(),
    ollama_port: null,
    local_tags: [],
    env: new Map(),
    in_terminal: false,
    disabled: false,
    own_skills: true,
    own_servers: true
  }),

  /** Null for an agent this version does not know. Settings of older versions are brought up to date. */
  from(raw: unknown): ProviderSettings | null {
    const f = fields(raw)
    const kind = str(f.kind) as AgentKind
    if (!AGENTS.has(kind)) return null
    const none = ProviderSettings.default(kind)
    // Older versions ran Antigravity through the Gemini CLI, now an agent of its own.
    const wasGemini = kind === 'antigravity' && f.command === 'gemini'
    const old = wasGemini ? [] : strs(f.models).filter((model) => !OLD_CATALOGUE_MODELS.has(model))
    const port = f.ollama_port
    return {
      kind,
      auth: AuthMode.from(f.auth),
      command: wasGemini || kind === 'ollama' ? none.command : str(f.command, none.command),
      extra_args: strs(f.extra_args),
      extra_models: [...new Set([...strs(f.extra_models), ...old])],
      listed: f.listed ? ListedModels.from(f.listed) : null,
      default_model: wasGemini ? none.default_model : str(f.default_model, none.default_model),
      default_effort: Effort.from(f.default_effort),
      default_permission: Permission.from(f.default_permission),
      ollama_port: typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65_536 ? port : null,
      local_tags: [],
      env: mapOf((value) => str(value))(f.env),
      in_terminal: bool(f.in_terminal, false),
      disabled: bool(f.disabled, false),
      own_skills: bool(f.own_skills, true),
      own_servers: bool(f.own_servers, true)
    }
  },

  /** As it is saved: what is not set is left out. */
  toJson: (s: ProviderSettings): object => ({
    kind: s.kind,
    auth: s.auth,
    command: s.command,
    extra_args: s.extra_args,
    extra_models: s.extra_models,
    listed: s.listed && ListedModels.toJson(s.listed),
    default_model: s.default_model,
    ...(s.ollama_port !== null && { ollama_port: s.ollama_port }),
    default_effort: s.default_effort,
    default_permission: s.default_permission,
    ...(s.env.size && { env: Object.fromEntries([...s.env].sort(([a], [b]) => (a < b ? -1 : 1))) }),
    ...(s.in_terminal && { in_terminal: true }),
    ...(s.disabled && { disabled: true }),
    ...(!s.own_skills && { own_skills: false }),
    ...(!s.own_servers && { own_servers: false })
  })
}
