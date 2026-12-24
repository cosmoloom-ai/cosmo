import type { ChangedFile } from '../../core/git/changes'
import { commitDetail, type CommitDetail, commitFileDiff, type DiffLine, refs, userAsked } from '../../core/git'
import { abortOperation, checkout, cherryPick, continueOperation, forcePushWithLease, headMessage, headPushed, revert, switchBranch, wentThrough } from '../../core/git_ops'
import { amendLast } from '../../core/review/commit'
import { bringIn, mergeInto } from '../../core/review/merge'
import * as placesOf from '../../core/review/places'
import { BranchState, fetch, publish, pull, push } from '../../core/source_control'
import type { Comparison, HeadInfo, History, HistoryKey, Places, ResetMode, StashRow } from '../../shared/git'
import type { Checkout } from '../../shared/review'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** Ways to get level with the remote. */
export type SyncKind = 'fetch' | 'pull' | 'push' | 'publish' | 'sync' | 'force_push'

/** The repository itself: its remote, its branches and tags, its history, what was put away. */
export const gitFeature = (app: App) => {
  const { git: repo } = app
  const topOf = ({ root, cwd }: Checkout): string => (app.workspaces.get(root), repo.checkouts.top(cwd))
  const undoable = (at: Checkout, back: (() => Promise<unknown>) | null): string | null => back && repo.undo.add((id) => changing(at, ['undo', id], back))

  /** What talks to a remote now, by checkout. */
  const syncing = new Map<string, AbortController>()

  /** Does something the user asked for, once however often it is clicked meanwhile, and tells those who show the checkout. */
  const once = <T>(at: Checkout, job: readonly unknown[], work: (top: string) => Promise<T>): Promise<T> => {
    const top = topOf(at)
    return repo.once([top, ...job], async () => {
      try {
        return await userAsked(() => work(top))
      } finally {
        repo.checkouts.changed(at.cwd)
      }
    })
  }
  /** The same for what changes the checkout itself: after what is still being done to it. */
  const changing = <T>(at: Checkout, job: readonly unknown[], change: (top: string) => Promise<T>): Promise<T> => once(at, job, (top) => repo.inTurn(top, () => change(top)))
  const branchOf = async (at: Checkout): Promise<{ state: BranchState; branch: string; base: string }> => {
    const { state } = await repo.changes.fresh(at)
    const base = BranchState.baseBranch(state)
    if (state.branch === null || base === null) throw new Error(text('git.no_base'))
    return { state, branch: state.branch, base }
  }

  return {
    call: {
      /** False when the user stopped it. */
      sync: (at: Checkout, kind: SyncKind): Promise<boolean> =>
        once(at, [kind], async (top) => {
          const { state } = await repo.changes.fresh(at)
          const stop = new AbortController()
          const { signal } = stop
          syncing.set(top, stop)
          try {
            if (kind === 'force_push') await forcePushWithLease(top, signal)
            else if (kind === 'publish') {
              if (state.branch === null || state.remote === null) throw new Error(text('git.nowhere_to_publish'))
              await publish(top, state.remote, state.branch, signal)
            }
            // What waits for the network can be stopped; once files change, it goes on to its end.
            if (kind === 'fetch' || kind === 'pull' || kind === 'sync') await fetch(top, signal)
            if (kind === 'pull' || kind === 'sync') await pull(top)
            if (kind === 'push' || kind === 'sync') await push(top, signal)
          } catch (e) {
            if (signal.aborted) return false
            throw e
          } finally {
            if (syncing.get(top) === stop) syncing.delete(top)
          }
          if (state.branch !== null && kind !== 'fetch') void repo.pulls.refresh(at.root, top, state.branch)
          return true
        }),
      stopSync: (at: Checkout): void => syncing.get(topOf(at))?.abort(),
      /** The last commit, before it is changed. */
      head: (at: Checkout): Promise<HeadInfo> => userAsked(async () => {
        const top = topOf(at)
        const [message, pushed] = await Promise.all([headMessage(top), headPushed(top)])
        return { message, pushed }
      }),
      /** Changes the last commit; the id to undo it with. */
      amend: async (at: Checkout, message: string) => undoable(at, await changing(at, ['amend', message], (top) => amendLast(top, message))),

      /** Goes on with, or gives up, the merge or rebase that waits. */
      goOn: (at: Checkout) => changing(at, ['go on'], async (top) => {
        const { state } = await repo.changes.fresh(at)
        if (state.operation) await continueOperation(top, state.operation)
      }),
      giveUp: (at: Checkout) => changing(at, ['give up'], async (top) => {
        const { state } = await repo.changes.fresh(at)
        if (state.operation) await abortOperation(top, state.operation)
      }),
      /** Merges the checkout's branch into the base on this computer; where it went, and how to undo it. */
      merge: (at: Checkout): Promise<{ into: string; undo: string | null }> => changing(at, ['merge'], async () => {
        const { branch, base } = await branchOf(at)
        const { undo } = await mergeInto(at.root, branch, base)
        repo.checkouts.changed(at.root)
        return { into: base, undo: undoable({ root: at.root, cwd: at.root }, undo) }
      }),
      /** Brings the base into the checkout's branch; false when conflicts wait there now. */
      update: (at: Checkout): Promise<boolean> => changing(at, ['update'], async (top) => bringIn(top, (await branchOf(at)).state.base!)),

      switchTo: (at: Checkout, branch: string) => changing(at, ['switch', branch], (top) => switchBranch(top, branch)),
      checkout: (at: Checkout, rev: string) => changing(at, ['checkout', rev], (top) => checkout(top, rev)),
      newBranch: (at: Checkout, name: string, from: string | null, go: boolean) => changing(at, ['new branch', name, from, go], (top) => placesOf.newBranch(top, name, from, go)),
      renameBranch: (at: Checkout, from: string, to: string) => changing(at, ['rename branch', from, to], (top) => placesOf.renameBranch(top, from, to)),
      deleteBranch: async (at: Checkout, name: string, force: boolean) => undoable(at, await changing(at, ['delete branch', name, force], (top) => placesOf.deleteBranch(top, name, force))),
      newTag: (at: Checkout, name: string, rev: string, message: string) => changing(at, ['new tag', name, rev, message], (top) => placesOf.newTag(top, name, rev, message)),
      deleteTag: async (at: Checkout, name: string) => undoable(at, await changing(at, ['delete tag', name], (top) => placesOf.deleteTag(top, name))),
      /** Names to pick from, newest first. */
      names: async (at: Checkout): Promise<string[]> => {
        const { branches, remotes, tags } = await refs(topOf(at))
        return [...branches, ...remotes, ...tags].map(({ name }) => name)
      },

      stash: (at: Checkout, message: string): Promise<boolean> => changing(at, ['stash', message], (top) => placesOf.stashSave(top, message)),
      takeStash: (at: Checkout, stash: StashRow, how: 'apply' | 'pop') => changing(at, [how, stash.hash], (top) => placesOf.stashTake(top, stash, how)),
      dropStash: async (at: Checkout, stash: StashRow) => undoable(at, await changing(at, ['drop', stash.hash], (top) => placesOf.stashDrop(top, stash))),

      commit: (at: Checkout, hash: string): Promise<CommitDetail> => commitDetail(topOf(at), hash),
      commitDiff: (at: Checkout, hash: string, file: Pick<ChangedFile, 'path' | 'old_path'>): Promise<DiffLine[]> => commitFileDiff(topOf(at), hash, file),
      compare: (at: Checkout, from: string, to: string): Promise<Comparison> => placesOf.compare(topOf(at), from, to),
      compareDiff: (at: Checkout, from: string, to: string, file: Pick<ChangedFile, 'path' | 'old_path'>): Promise<DiffLine[]> => placesOf.compareDiff(topOf(at), from, to, file),
      /** False when conflicts wait there now; so with `revert`. */
      cherryPick: (at: Checkout, hash: string): Promise<boolean> => changing(at, ['pick', hash], (top) => wentThrough(top, () => cherryPick(top, hash))),
      revert: (at: Checkout, hash: string): Promise<boolean> => changing(at, ['revert', hash], (top) => wentThrough(top, () => revert(top, hash))),
      reset: async (at: Checkout, rev: string, mode: ResetMode) => undoable(at, await changing(at, ['reset', rev, mode], (top) => placesOf.reset(top, rev, mode)))
    },
    live: {
      places: snapshot<Checkout, Places>((at) => repo.checkouts.read(at.cwd, 'places', (top) => placesOf.places(top, repo.checkouts.mainOf(at.root, top))), ({ cwd }, changed) => repo.checkouts.follow(cwd, changed)),
      history: snapshot<HistoryKey, History>(async ({ root, cwd, ref, limit }) => {
        const commits = await placesOf.history(topOf({ root, cwd }), ref, limit + 1)
        return { commits: commits.slice(0, limit), more: commits.length > limit }
      }, ({ cwd }, changed) => repo.checkouts.follow(cwd, (paths) => {
        // Files that change make no commits.
        if (paths.length === 0 || paths.some((file) => file.startsWith('.git/') || file.startsWith('refs') || /^[A-Z_]+$/.test(file) || file.startsWith('worktrees/'))) changed()
      }))
    }
  }
}
