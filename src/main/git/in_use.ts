import type { Live, MergedPr } from '../../core/cleanup'
import { type RunInfo, RunState } from '../../core/orchestrator'
import type { CardPr } from '../../core/worktree_create'
import { worktreeOf } from '../../core/worktree_meta'

/** What cleanup has to be told about a project, as only the app knows it: its sessions, and which one is on screen. */
export function inUse(root: string, runs: readonly RunInfo[], isOnScreen: (run: string) => boolean, open: ReadonlyMap<string, CardPr>, merged_prs: MergedPr[]): Live {
  const folder = ({ cwd }: RunInfo): string => cwd || root
  const onScreen = runs.find(({ id }) => isOnScreen(id))
  return {
    agents: runs.filter(({ state }) => RunState.isLive(state)).map(folder),
    // The project's own terminals the core reads itself.
    terminals: [],
    // Also those that ended: the mission's books decide when their work has served.
    missions: runs.filter(({ mission }) => mission !== null).map(folder),
    active: onScreen ? worktreeOf(folder(onScreen)) : null,
    activity: runs.map((run) => [folder(run), run.ended ?? run.started]),
    open_prs: new Map([...open].map(([branch, { number }]) => [branch, number])),
    merged_prs
  }
}
