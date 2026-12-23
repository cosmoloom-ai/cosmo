/**
 * Short names handed out once per app run: `ws1` (a workspace), `ws1.tab2` (a terminal layout), `ws1.term3` (a shell
 * terminal), `ws1.agent1` (an agent session's own terminal). `n` is null for a workspace.
 */
export type Handle = { kind: 'workspace'; workspace: number; n: null } | { kind: 'tab' | 'term' | 'agent'; workspace: number; n: number }

export const Handle = {
  /** `null` when it is no handle: a raw terminal id, a run id, a folder… */
  parse(s: string): Handle | null {
    const parts = /^ws(\d{1,9})(?:\.(tab|term|agent)(\d{1,9}))?$/.exec(s)
    if (!parts) return null
    const workspace = Number(parts[1])
    return parts[2] ? { kind: parts[2] as 'tab' | 'term' | 'agent', workspace, n: Number(parts[3]) } : { kind: 'workspace', workspace, n: null }
  },
  workspace: (n: number): string => `ws${n}`,
  tab: (workspace: number, n: number): string => `ws${workspace}.tab${n}`,
  terminal: (workspace: number, n: number): string => `ws${workspace}.term${n}`,
  agent: (workspace: number, n: number): string => `ws${workspace}.agent${n}`
}
