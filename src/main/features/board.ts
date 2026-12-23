import { Emitter } from '../../core/util/emitter'
import { Board, StatusDef } from '../../core/workspace_status'
import { updateEach, updateFile } from '../../core/worktree_meta'
import type { Lane } from '../../shared/board'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

/** The lanes of the board of worktrees: the user's own statuses. Which lane a worktree is in is a fact of the worktree (`worktrees.setStatus`). */
export const boardFeature = (app: App) => {
  const changes = new Emitter<{ change: void }>()
  const lanes = (): Lane[] => Board.load().statuses.map((lane) => ({ ...lane, usual: StatusDef.isDefaultLabel(lane) }))
  const change = (edit: (board: Board) => void): void => {
    Board.update(edit)
    changes.emit('change')
  }

  return {
    call: {
      add: (label: string): void => change((board) => void Board.add(board, label)),
      edit: (id: string, patch: Partial<Omit<StatusDef, 'id'>>): void => change((board) => Board.edit(board, id, patch)),
      move: (id: string, to: number): void => change((board) => Board.move(board, id, to)),
      /** Takes a lane away. What has its status gets that of the lane `to`, and so do `cards`: those that are in it without a status. */
      remove(id: string, to: string, cards: Record<string, string[]>): void {
        if (id === to || !lanes().some((lane) => lane.id === to)) throw new Error(`No other lane ${to}`)
        for (const [root, folders] of Object.entries(cards)) updateEach(app.workspaces.get(root).ws.store, folders, (meta) => void (meta.status = to))
        resettle((status) => (status === id ? to : status))
        change((board) => void Board.remove(board, id))
      },
      /** The lanes Cosmo came with. What is in one of the user's own goes on without a status. */
      reset(): void {
        const usual = Board.from(undefined).statuses
        resettle((status) => (usual.some(({ id }) => id === status) ? status : null))
        change((board) => void (board.statuses = []))
      }
    },
    live: {
      lanes: snapshot<'all', Lane[]>(lanes, (_all, changed) => changes.on('change', changed))
    }
  }

  /** Gives the worktrees of every open project the status `next` says. */
  function resettle(next: (status: string | null) => string | null): void {
    for (const { root, ws } of app.workspaces.all()) {
      updateFile(ws.store, (file) => {
        for (const meta of file.worktrees.values()) meta.status = next(meta.status)
      })
      app.git.trees.changed(root)
    }
  }
}
