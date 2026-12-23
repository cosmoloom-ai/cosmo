import type { AgentKind } from '../core/providers'

/**
 * `unknown`: nobody looked yet · `auth`: signing in needs an answer, or failed · `hostkey`: its key is new or has changed ·
 * `asleep`: a WSL distro that is not running, which starts by itself · `gone`: a distro that is no longer there.
 */
export type MachineState = 'unknown' | 'checking' | 'online' | 'auth' | 'hostkey' | 'error' | 'asleep' | 'gone'

export interface MachineInfo {
  id: string
  name: string
  kind: 'ssh' | 'wsl'
  /** `ada@build-box:2222`, or the distro. */
  address: string
  /** The command that connects to it by hand. */
  command: string
  on: boolean
  state: MachineState
  /** What ssh said when it failed. */
  detail: string
  /** What is there; null: not known yet. */
  has: { git: string | null; agents: AgentKind[] } | null
  forwards: ForwardInfo[]
}

export interface ForwardInfo {
  /** The port here, and the one of the machine it leads to. */
  local: number
  remote: number
  state: 'starting' | 'running' | 'stopped' | 'failed'
  /** Why it failed. */
  detail: string
}

/** A host of `~/.ssh/config`. */
export interface SshHost {
  alias: string
  address: string
  /** The host it is reached through. */
  via: string | null
  /** It is one of the machines already. */
  added: boolean
}

export interface DistroInfo {
  name: string
  running: boolean
  added: boolean
}

export interface RemoteFolder {
  path: string
  git: boolean
  folders: { name: string; git: boolean }[]
}
