import type { AuthStatus } from '../core/agent_auth'
import type { AgentKind, AuthMode, Permission } from '../core/providers'
import { Effort } from '../core/providers/choices'

/** What the window knows of the agents: which are there, what one can choose of each, and how each is set up. */

/** Who does a piece of work, and how. `default` as the model or the effort leaves it to the agent. */
export interface AgentChoice {
  agent: AgentKind
  model: string
  effort: Effort
  permission: Permission
}

export interface ModelOption {
  id: string
  label: string
  /** The efforts it takes, `default` first, then as its CLI lists them; empty: it takes none. */
  efforts: Effort[]
  /** The one it runs at when none is chosen; null: its agent does not say. */
  default_effort: Effort | null
}

/** A login an agent runs under. */
export interface AccountInfo {
  /** null: the System default, the login the agent has without Cosmo. */
  id: string | null
  /** The user's name for it; empty for the System default. */
  label: string
  /** null: not known yet. */
  status: AuthStatus | null
  checking: boolean
  /** New sessions use it. */
  active: boolean
  /** The time its usage limit ends, as a clock shows it; null: it is on none. */
  limit_until: string | null
}

export interface AgentInfo {
  id: AgentKind
  name: string
  /** null: nobody looked for it yet. */
  installed: boolean | null
  /** The command the user set for it, when there is no such program; null: it is there, or they set none. */
  lost_command: string | null
  /** The user took it out of the menus. */
  off: boolean
  /** Where the agent's own documentation is. */
  homepage: string
  /** The command that installs it here; null: only its homepage tells how. */
  install: string | null
  /** It runs on this system. */
  available: boolean
  /** The models to choose from, as its CLI lists them. */
  models: ModelOption[]
  /** The one it runs on when none is chosen, by its id; null: it does not say. */
  default_model: string | null
  /** Its CLI takes a model; one that does not uses what its own settings say. */
  takes_model: boolean
  /** The efforts for its own default model, and for one that is not in the list. */
  efforts: Effort[]
  /** The modes its CLI has a flag for. In any other it follows its own settings. */
  permissions: Permission[]
  /** What a session starts with when nothing is chosen. */
  defaults: Omit<AgentChoice, 'agent'>
  /** Its CLI is being asked for its models. */
  listing: boolean
  /** The System default first, then those the user saved. */
  accounts: AccountInfo[]
}

export interface AgentList {
  agents: AgentInfo[]
  default_agent: AgentKind
  /** A session that stops on a usage limit goes on with the next account. */
  auto_switch: boolean
}

/** An agent of the protocol's registry, to add with one press. */
export interface AgentOffer {
  id: string
  name: string
  about: string
  version: string
  licence: string
  homepage: string
  /** What Cosmo would start, or the server it would download from; null: nothing for this computer that can be checked. */
  start: string | null
  download: boolean
  /** The program that it needs and that is not here (`npx`, `uvx`). */
  missing: string | null
  /** It is being fetched. */
  adding: boolean
  /** It is on the list, in this version. */
  added: { agent: AgentKind; version: string } | null
}

export type AuthAction = 'login' | 'device_login' | 'logout'

/** One agent as its page in the settings shows it. */
export interface AgentPage {
  id: AgentKind
  command: string
  /** Its usual command. */
  usual_command: string
  extra_args: string
  extra_models: string
  /** `NAME=value`, one a line. */
  env: string
  auth: AuthMode
  /** The variable that carries an API key to it; null: it takes none. */
  key_env: string | null
  /** A key is in the keychain. */
  key_saved: boolean
  can: Record<AuthAction, boolean>
  /** Cosmo can be connected to it directly; `in_terminal`: the user wants it in its terminal all the same. */
  connects: boolean
  in_terminal: boolean
  /** The user added it, and can take it off the list. */
  added: boolean
  /** Several accounts can be used side by side. */
  many_accounts: boolean
  /** The folder of its usual login, as the user would write it; empty when it keeps none of its own. */
  login_folder: string
  /** Its CLI can list its models. */
  lists_models: boolean
  integration: IntegrationInfo | null
  /** The port of the local server, for Ollama. */
  port: number | null
}

export interface IntegrationInfo {
  status: 'no_agent' | 'missing' | 'installed' | 'outdated'
  /** It tells the agent's state, not only its session. */
  state: boolean
  /** The file it is in. */
  file: string
}

/** What a page changes. Everything is optional: only what is given is changed. */
export interface AgentPatch {
  off?: boolean
  auth?: AuthMode
  command?: string
  extra_args?: string
  extra_models?: string
  env?: string
  port?: number | null
  in_terminal?: boolean
  defaults?: Partial<Omit<AgentChoice, 'agent'>>
}

/** A command of an agent the user follows in a small terminal: signing in or out, installing it. Without an agent: another tool's sign-in (`gh`). */
export interface AgentRun {
  id: string
  agent: AgentKind | null
  name: string
  what: AuthAction | 'install'
  /** To be typed into the agent, which itself runs; empty: it asks by itself. null: the command does it alone. */
  type: string | null
}

/** Columns and rows of its terminal: they do not change, so nothing is drawn twice. */
export const RUN_SIZE = [96, 18] as const

export interface AgentRunState {
  /** The page to open, and the code to enter there. */
  url: string | null
  code: string | null
  running: boolean
  /** It ended without an error. */
  ok: boolean
}

/** The model `id` means; for `default` the one that is, when its agent says which. */
export const modelOf = (agent: AgentInfo, id: string): ModelOption | undefined => {
  const wanted = !id || id === 'default' ? agent.default_model : id
  return agent.models.find((model) => model.id === wanted)
}

/** The efforts a session of `agent` on `model` can take. */
export const effortsOf = (agent: AgentInfo, model: string): Effort[] => modelOf(agent, model)?.efforts ?? agent.efforts

/** `effort` where the model takes it, else the nearest one below, else the agent's own. */
export function effortThatFits(efforts: readonly Effort[], effort: Effort): Effort {
  if (efforts.includes(effort)) return effort
  const wanted = Effort.rank(effort)
  const below = efforts.filter((other) => other !== 'default' && Effort.rank(other) >= 0 && Effort.rank(other) < wanted)
  return below.toSorted((a, b) => Effort.rank(a) - Effort.rank(b)).at(-1) ?? 'default'
}
