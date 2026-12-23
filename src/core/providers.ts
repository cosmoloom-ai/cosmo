import { availableHere, takesModel } from './providers/catalog'
import { agentKinds, isAgent, isGone, specOf } from './providers/specs'
import { configEnv, launch, launchWith } from './providers/launch'
import { opencodeV2 } from './providers/opencode'
import type { AgentKind as Kind, AgentSpec as Spec } from './providers/types'

export { AuthMode, Effort, Permission } from './providers/choices'
export * as agentOffers from './providers/agent_offers'
export { resolveCommand } from './providers/command'
export { answersHeadless, complete } from './providers/complete'
export * as detect from './providers/detect'
export type { Launch } from './providers/launch'
export * as models from './providers/models'
export { opencodeMajor } from './providers/opencode'
export * as ownAgents from './providers/own_agents'
export type { Connection, Env, Level, PermissionFlags, PromptMode, Protocol, TrustPreset } from './providers/types'

/**
 * The coding agents Cosmo can run: those of one table (`providers/catalog.ts`), and those the user adds (`providers/own_agents.ts`).
 * One of the table can run its own interactive UI in a real terminal, started with its plain command and only the flags the user picked.
 * Some also have a headless mode, which Cosmo uses for one-shot jobs; with an API key those can ask the vendor's HTTP API directly.
 * One the user adds speaks the Agent Client Protocol, and is always connected.
 */
export type AgentKind = Kind

/** One agent of the catalogue. */
export type AgentSpec = Spec

export const AgentKind = {
  CLAUDE_CODE: 'claude_code',
  CODEX: 'codex',
  ANTIGRAVITY: 'antigravity',
  OLLAMA: 'ollama',

  /** Every agent, in the order pickers show them. */
  all: agentKinds,
  default: (): AgentKind => 'claude_code',
  fromId: (id: string): AgentKind | null => agentKinds().find((kind) => kind === id) ?? null,
  /** A saved id; one from a newer Cosmo must not make the whole file unreadable. */
  from: (raw: unknown): AgentKind => (isAgent(raw) ? raw : 'claude_code'),

  /** Whether a saved id names an agent, also one that was taken off the list. */
  isAgent,
  isGone,

  spec: specOf,
  id: (kind: AgentKind): string => kind,
  label: (kind: AgentKind): string => specOf(kind).name,
  level: (kind: AgentKind): AgentSpec['level'] => specOf(kind).level,
  /** Keychain entry of the agent's API key, if it takes one. */
  keyName: (kind: AgentKind): string | null => specOf(kind).key_slot,
  /** The variable the CLI reads its API key from. */
  keyEnv: (kind: AgentKind): string | null => specOf(kind).key_env,

  launch,
  launchWith,
  opencodeV2,
  configEnv
} as const

export const AgentSpec = {
  /** The install command for this system, if one is documented. */
  installHint({ install, install_windows }: AgentSpec): string | null {
    if (process.platform !== 'win32') return install
    if (install_windows) return `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm ${install_windows} | iex"`
    // `curl … | bash` does not run on Windows; npm does.
    return install?.startsWith('npm ') ? install : null
  },

  availableHere,
  takesModel
}
