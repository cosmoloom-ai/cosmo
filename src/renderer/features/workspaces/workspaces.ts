import { useEffect, useRef } from 'react'
import type { RecentFolder, WorkspaceInfo, WorkspaceList } from '../../../shared/app'
import { attempt } from '../../kit/toasts'
import { api, live, useLive } from '../../lib/ipc'
import { showWorkspace, useNav, useRoot } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'

export const useWorkspaces = (): WorkspaceList | undefined => useLive(live.workspaces.all, 'all')

const NONE: readonly RecentFolder[] = []
/** Projects the user's agents worked in and Cosmo has not opened yet. */
export const useWorkedIn = (): readonly RecentFolder[] => useLive(live.workspaces.workedIn, 'all') ?? NONE

/** The workspace on screen, once it is known. */
export function useWorkspace(): WorkspaceInfo | null {
  const root = useRoot()
  return useWorkspaces()?.open.find((workspace) => workspace.root === root) ?? null
}

/** The user's own name for a workspace, or its folder's. */
export const useWorkspaceName = ({ root, name }: Pick<WorkspaceInfo, 'root' | 'name'>): string => usePrefs((prefs) => prefs.sidebar.ws_names[root]) || name

/** The name of an open project; empty while it is not known, and for null. */
export function useProjectName(root: string | null): string {
  const name = useWorkspaces()?.open.find((workspace) => workspace.root === root)?.name ?? ''
  return usePrefs((prefs) => (root === null ? '' : prefs.sidebar.ws_names[root])) || name
}

/** Puts a workspace on screen, and remembers it for the next start. */
export function switchTo(root: string): void {
  showWorkspace(root)
  void api.workspaces.show(root)
}

export const openFolder = (folder: string): Promise<void> => attempt(async () => showWorkspace(await api.workspaces.open(folder))).then(() => {})
export const chooseFolder = (): Promise<void> => attempt(async () => {
  const root = await api.workspaces.choose()
  if (root) showWorkspace(root)
}).then(() => {})

/** Keeps the workspace on screen one that is open: at the start the last one, and after a close the one the main process picked. */
export function useOpenWorkspace(list: WorkspaceList | undefined): void {
  const known = useRef<readonly string[]>([])
  useEffect(() => {
    if (!list) return
    const roots = list.open.map(({ root }) => root)
    const { root } = useNav.getState()
    // One that was just opened may be on screen before the list has it.
    const isGone = root !== null && !roots.includes(root) && known.current.includes(root)
    if (root === null || isGone) showWorkspace(list.active)
    known.current = roots
  }, [list])
}
