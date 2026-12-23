import type { Permission } from './choices'

/** Stable ids of the agents, as stored in settings and workspace files. */
export type AgentKind =
  | 'claude_code' | 'codex' | 'antigravity' | 'ollama' | 'claude_agent_teams' | 'copilot' | 'cursor' | 'opencode' | 'opencode2' | 'grok' | 'kimi'
  | 'qwen_code' | 'kiro' | 'goose' | 'aider' | 'amp' | 'kilocode' | 'cline' | 'continue' | 'droid' | 'crush' | 'auggie' | 'devin' | 'mistral_vibe'
  | 'deepseek_harness' | 'reasonix' | 'qoder' | 'qoder_cn' | 'zcode' | 'codebuddy' | 'codebuff' | 'freebuff' | 'command_code' | 'pi' | 'omp'
  | 'prime_agent' | 'ante' | 'autohand' | 'minimax_code' | 'muse' | 'hermes' | 'rovo_dev' | 'openclaw' | 'trae' | 'mimo_code' | 'openclaude' | 'jcode'
  | OwnKind

/** An agent the user added (`own_agents.ts`). */
export type OwnKind = `own:${string}`

/** Environment variables in the order they are set; a later one wins. */
export type Env = [name: string, value: string][]

/**
 * How deeply Cosmo integrates an agent. `deep`: also has a headless mode whose output Cosmo reads (one-shot design jobs).
 * `terminal`: interactive runs only; its state comes from terminal signals and what the screen shows.
 */
export type Level = 'deep' | 'terminal'

/** How the first prompt reaches an interactive run. */
export type PromptMode =
  /** A positional argument, after `--` with `separator`. */
  | { kind: 'arg'; separator: boolean }
  /** `<flag> <prompt>`. */
  | { kind: 'flag'; value: string }
  /** `<flag><prompt>` as one argument (`--query=`). */
  | { kind: 'joined'; value: string }
  /** Typed into the running UI once it is ready, then Enter. */
  | { kind: 'type' }

/** Flags per permission mode; `null`: the CLI has no such mode and follows its own settings. */
export interface PermissionFlags {
  plan: string[] | null
  /** Ask before every action (stands in for "Plan" when there is no plan mode). */
  ask: string[] | null
  accept_edits: string[] | null
  /** Approves safe actions, asks on risky ones. */
  auto: string[] | null
  /** Bypasses every prompt. */
  full: string[] | null
  /** The variable that bypasses every prompt. */
  full_env: [name: string, value: string] | null
}

/** How an agent takes a reasoning level; `levels` are the CLI's own names, lowest first. */
export type EffortFlag =
  | { kind: 'value'; flag: string; levels: string[] }
  /** `-c model_reasoning_effort=<level>`. */
  | { kind: 'codex_config'; levels: string[] }
  | { kind: 'env'; name: string; levels: string[] }

/** The vendor's HTTP API that answers one-shot jobs with an API key. */
export type Api = 'anthropic' | 'open_ai' | 'gemini'

/** Where an agent keeps "this folder is trusted" (see `trust.ts`). */
export type TrustPreset = 'claude' | 'codex' | 'cursor' | 'copilot' | 'qoder' | 'qoder_cn' | 'qwen_code' | 'antigravity' | 'kimi'

/** The shape of what a listing command prints (read in `model_replies.ts`). */
export type Reply =
  | 'id_per_line' | 'tab_separated' | 'dash_labelled' | 'table' | 'bulleted' | 'omp_json' | 'id_then_json' | 'kiro_json' | 'name_then_id'
  | 'claude_control' | 'copilot_help' | 'supported_in_help' | 'id_and_note' | 'kimi_json' | 'reasonix_json' | 'ante_json'
  /** Conversations over the program's stdio (`model_rpc.ts`). */
  | 'codex_rpc' | 'acp'

/** The command that lists an agent's models. */
export interface ModelListing {
  /** Another executable of the agent that lists them; `null`: the agent's own. */
  program: string | null
  args: string[]
  reply: Reply
}

/** A language agents are talked with by programs: Claude Code's and Codex's own ones, or the Agent Client Protocol. */
export type Protocol = 'claude' | 'codex' | 'acp'

/** How Cosmo is connected to an agent without its terminal. */
export interface Connection {
  protocol: Protocol
  /** Another executable of the agent that talks so; `null`: the agent's own. */
  program: string | null
  /** What makes it talk so. */
  args: string[]
  /** What it calls its modes, where the names do not tell what they allow. */
  modes: Partial<Record<Permission, string>>
  /** A session begun so goes on in its terminal and the other way round: both keep it in the same place under the same id. */
  same_sessions: boolean
}

/** One agent of the catalogue. */
export interface AgentSpec {
  id: AgentKind
  /** The agent's other public id, accepted where a user types one. */
  catalog_id: string
  name: string
  vendor: string
  level: Level
  /** Executable name (Windows shims are found through PATHEXT). */
  command: string
  /** Other executable names of the same agent. */
  aliases: string[]
  /** Other executables that must be installed too. */
  requires: string[]
  /** Arguments that always follow the executable. */
  launch_args: string[]
  prompt: PromptMode
  permissions: PermissionFlags
  model_flag: string | null
  /** Takes the provider half of `provider/model`. */
  provider_flag: string | null
  effort: EffortFlag | null
  /** Resume arguments; `{id}` is the agent's session id. */
  resume: string | null
  /** The variable the CLI reads an API key from. */
  key_env: string | null
  /** Keychain entry of that key (agents of one vendor share it). */
  key_slot: string | null
  api: Api | null
  /** Install command (POSIX shell). */
  install: string | null
  /** Official PowerShell installer. */
  install_windows: string | null
  homepage: string
  /** Not available on Windows. */
  unix_only: boolean
  /** `null`: no documented listing. */
  list_models: ModelListing | null
  /** `null`: it can only be run in its terminal. */
  connection: Connection | null
  /** Nobody knows how it runs in a terminal: Cosmo is connected to it, or it does not run. */
  only_connected: boolean
  trust: TrustPreset | null
}

/** An agent that the user added, by the command that makes it speak the Agent Client Protocol. */
export interface OwnAgent {
  id: OwnKind
  name: string
  command: string
  args: string[]
  /** What it wants in its environment at the least; the user can change it like any agent's. */
  env: Env
  homepage: string
  /** Its id and version in the protocol's registry; null: the user wrote the command. */
  offer: { id: string; version: string } | null
}
