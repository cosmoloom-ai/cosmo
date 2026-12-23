/**
 * The lanes of the workspace board: every worktree card is in the lane of its status (`worktree_meta`), which a drag or an
 * agent's `cosmo worktree set --workspace-status` sets.
 */
export interface StatusDef {
  id: string
  label: string
  color: string
  icon: string
}

/** The colours a lane can have, by name: the app's tones, and those of a running, waiting and finished agent. */
export const COLORS = ['plain', 'blue', 'teal', 'violet', 'orange', 'green', 'red', 'gray', 'running', 'waiting', 'done'] as const
export type LaneColor = (typeof COLORS)[number]
/** The icons a lane can have, by name. */
export const ICONS = ['ring', 'dot', 'spinner', 'dashed', 'ellipsis', 'pull-request', 'timer', 'flag', 'alert', 'pause', 'play', 'check', 'ban'] as const
export type LaneIcon = (typeof ICONS)[number]

export const BUILT_IN: readonly StatusDef[] = [
  { id: 'todo', label: 'Todo', color: 'plain', icon: 'ring' },
  { id: 'in-progress', label: 'In progress', color: 'running', icon: 'spinner' },
  { id: 'in-review', label: 'In review', color: 'waiting', icon: 'pull-request' },
  { id: 'completed', label: 'Done', color: 'done', icon: 'check' }
]
/** Cards without a status, or with one that is no lane, are here. */
const FALLBACK = 'in-progress'

export const StatusDef = {
  /** A built-in lane under its built-in name is shown translated. */
  isDefaultLabel: (lane: StatusDef): boolean => BUILT_IN.some(({ id, label }) => lane.id === id && lane.label === label)
}

/** The lane of a card; null only when there are none. */
export function laneOf(status: string | null, lanes: readonly StatusDef[]): StatusDef | null {
  const byId = (id: string | null): StatusDef | undefined => lanes.find((lane) => lane.id === id)
  return byId(status) ?? byId(FALLBACK) ?? lanes[0] ?? null
}
