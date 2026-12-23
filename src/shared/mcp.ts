import type { AgentKey } from '../core/mcp'

/** An MCP server of Cosmo's list. The values of its variables or headers never come to the window, only their names. */
export interface McpInfo {
  id: string
  name: string
  /** The name as it is shown. */
  title: string
  http: boolean
  /** Its URL, or the command line that starts it. */
  line: string
  values: string[]
  /** The agents that do not get it. */
  off: string[]
  /** Projects Cosmo knows, and whether it is on there. */
  projects: { key: string; name: string; on: boolean }[]
  /** On in projects that come later. */
  later: boolean
  /** Its command is not on this computer. */
  missing: boolean
}

export interface McpList {
  /** The agents Cosmo gives servers to. */
  agents: { key: AgentKey; name: string }[]
  servers: McpInfo[]
}

/** A server that is set up in the agents' own files. */
export interface FoundServer {
  key: string
  title: string
  line: string
  agents: string[]
  /** The agents it is taken out of when it moves to Cosmo; empty: it can only be copied. */
  leaves: string[]
  /** The folders it is limited to. */
  folders: string[]
}

export interface McpFound {
  agents: FoundServer[]
  /** In the project's own files. */
  project: FoundServer[]
}

/** What a server said when it was asked. `sign_in`: it wants a sign-in, which the agents do. */
export type McpCheck = { state: 'works'; says: string | null } | { state: 'sign_in' } | { state: 'refused' } | { state: 'failed'; why: string }
