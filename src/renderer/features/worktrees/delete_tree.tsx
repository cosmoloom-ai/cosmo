import { type ReactNode, useCallback, useEffect, useState } from 'react'
import type { Tree, TreeLoss } from '../../../shared/worktrees'
import { Confirm } from '../../kit/dialog'
import { Busy } from '../../kit/status'
import { Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './worktrees.module.css'

/** Paths named one by one; the others are counted. */
const NAMED = 4
/** The same for names of worktrees. */
const NAMED_TREES = 8

function some(list: readonly string[], most: number): string {
  const named = list.slice(0, most).join(', ')
  return list.length > most ? `${named} ${t('wt.del_more', { n: list.length - most })}` : named
}

const isLoss = ({ dirty, unchecked }: TreeLoss): boolean => dirty.length > 0 || unchecked !== null

interface DeleteProps {
  root: string
  /** One, or several with one question. */
  trees: readonly Tree[]
  onClose: () => void
  onDone?: () => void
}

/** Asks before worktrees go, with what would be lost: first every one is looked at, then it is said. */
export function DeleteTrees({ root, trees, onClose, onDone }: DeleteProps) {
  // What is asked about stays as it was when the question came.
  const [asked] = useState(trees)
  const [losses, setLosses] = useState<TreeLoss[] | null>(null)
  const look = useCallback(() => Promise.all(asked.map(({ path }) => api.worktrees.inspect(root, path).catch((error: Error): TreeLoss => ({ dirty: [], ignored: [], unchecked: error.message, agents: [], terminals: 0, archive: false })))), [root, asked])
  useEffect(() => {
    let current = true
    void look().then((found) => current && setLosses(found))
    return () => {
      current = false
    }
  }, [look])
  const [one] = asked
  const isOne = asked.length === 1
  const loses = losses?.some(isLoss) ?? false
  // By force only over what was shown here: with changes made since, git refuses.
  const remove = async (): Promise<void> => {
    const { removed, kept, failed } = await (isOne ? only(root, one!.path, loses) : api.worktrees.removeAll(root, asked.map(({ path }, n) => ({ path, force: isLoss(losses![n]!) })))).catch(async (error: unknown) => {
      // Something was written since the question came: it says now what would be lost.
      setLosses(await look())
      throw error
    })
    onDone?.()
    if (failed.length) toast({ title: t('side.deleted_some_failed', { n: removed, error: failed[0]! }), tone: 'err', stay: 10_000 })
    else if (!kept.length) toast({ title: isOne ? t('worktrees.deleted', { name: one!.name }) : t('side.deleted_n', { n: removed }), tone: 'ok' })
    if (kept.length) tellKept(root, kept)
  }
  const action = losses === null ? t('worktrees.looking') : loses ? t('worktrees.delete_anyway') : isOne ? t('wt.del_action') : t('worktrees.delete_n', { n: asked.length })
  return (
    <Confirm
      title={isOne ? t('wt.del_title', { name: one!.name }) : t('side.del_many_title', { n: asked.length })} text={isOne ? t('wt.del_body') : t('side.del_many_body', { names: some(asked.map(({ name }) => name), NAMED_TREES) })}
      action={action} danger busy={losses === null} onConfirm={remove} onClose={onClose}
    >
      {losses === null ? <Busy>{t('worktrees.checking')}</Busy> : (
        <div className={styles.loss}>
          {isOne ? <Loss loss={losses[0]!} /> : asked.map((tree, n) => (isLoss(losses[n]!) || losses[n]!.agents.length > 0) && <Loss key={tree.path} name={tree.name} loss={losses[n]!} />)}
          <Rest losses={losses} />
          {losses.some(({ archive }) => archive) && <p>{t(isOne ? 'wt.del_archive' : 'worktrees.archive_each')}</p>}
          {isOne ? one!.branch !== null && <p>{t('wt.del_branch', { branch: one!.branch })}</p> : <p>{t('side.del_branches')}</p>}
        </div>
      )}
    </Confirm>
  )
}

const only = async (root: string, path: string, force: boolean): Promise<{ removed: number; kept: string[]; failed: string[] }> => {
  const kept = await api.worktrees.remove(root, path, force)
  return { removed: 1, kept: kept === null ? [] : [kept], failed: [] }
}

/** What cannot come back: work that is only there, and agents that are stopped. */
function Loss({ name, loss: { dirty, unchecked, agents } }: { name?: string; loss: TreeLoss }) {
  const lines: ReactNode[] = [
    dirty.length > 0 && t('wt.del_dirty', { n: dirty.length, files: some(dirty, NAMED) }),
    unchecked !== null && <>{t('wt.del_unchecked')}<br /><small>{unchecked}</small></>,
    agents.length > 0 && t('wt.del_agents', { n: agents.length, names: agents.join(', ') })
  ].filter(Boolean)
  if (name === undefined) return lines.map((line, n) => <Note key={n} tone="err">{line}</Note>)
  return <Note tone="err"><b>{name}</b>{lines.map((line, n) => <div key={n}>{line}</div>)}</Note>
}

function Rest({ losses }: { losses: readonly TreeLoss[] }) {
  const terminals = losses.reduce((sum, loss) => sum + loss.terminals, 0)
  const ignored = losses.flatMap((loss) => loss.ignored)
  return (
    <>
      {terminals > 0 && <p>{t('wt.del_terminals', { n: terminals })}</p>}
      {ignored.length > 0 && <p>{t('wt.del_ignored', { n: ignored.length, files: some([...new Set(ignored)], NAMED) })}</p>}
    </>
  )
}

/** Git keeps a branch that has commits of its own: it goes only when the user says so again. */
function tellKept(root: string, kept: readonly string[]): void {
  const isOne = kept.length === 1
  toast({ title: isOne ? t('wt.deleted_branch_kept', { branch: kept[0]! }) : t('worktrees.branches_kept', { n: kept.length }), tone: 'ok', stay: 10_000, actions: [{ label: t(isOne ? 'worktrees.delete_branch' : 'worktrees.delete_branches'), run: () => void attempt(async () => {
    const [failed] = await api.worktrees.deleteBranches(root, [...kept])
    if (failed) throw new Error(failed[1])
    toast({ title: isOne ? t('worktrees.branch_deleted', { branch: kept[0]! }) : t('worktrees.branches_deleted', { n: kept.length }), tone: 'ok' })
  }) }] })
}
