/**
 * What changed in a checkout, beside a task's talk or as a page of its own.
 *
 * `<Changes root cwd run onClose />` fills its parent, a flex column.
 *   root     the open workspace
 *   cwd      the folder the task works in: the main folder, a worktree, a folder in one of them, or a task folder with several repositories
 *   run      the session it is shown for: notes go to it, and in a folder several sessions share its own files come first and are the
 *            ones Commit takes; null: everything, and notes go to the agent that works there or to a new one
 *   onClose  shows a close button in its head, and Escape closes it
 *
 * Its look adapts to its width: the diff stands under the list of files, or from 900 px on beside it.
 *
 * For lists of tasks: `useLive(live.review.counts, { root, cwd, run })` gives `{ files, added, removed }` of a folder: since its branch
 * started, or in the main folder what is not committed; of all its repositories together, when it holds several. Undefined until it is
 * known, null where git may not run or finds no repository.
 * Many may be followed at once: a folder is watched once, and read again at most every two seconds.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LineTotals, sumLineTotals } from '../../../core/git/line_kinds'
import type { ChangeRow, Checkout } from '../../../shared/review'
import { Button, IconButton } from '../../kit/button'
import { MenuItem, MenuLine, useContextMenu } from '../../kit/menu'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive, useLiveState } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { fullPath } from '../../lib/paths'
import { usePrefs } from '../../lib/prefs'
import { askTrust } from '../workspaces/trust'
import { AllRepositories } from './all_repositories'
import { LineCounts } from './counts'
import { NoGit } from '../git/no_git'
import { FileView, type FileViewHandle } from './file_view'
import { canDiscard, canStage, type FileActions, Files, groupsOf, keyOf } from './files'
import { Foot } from './foot'
import { type Against, MoreMenu } from './more_menu'
import { NotesBar } from './notes'
import { useRepository } from './repositories'
import styles from './review.module.css'
import { tellDone, useSteps } from './steps'

export interface ChangesProps {
  root: string
  cwd: string
  run: string | null
  onClose?: () => void
}

export function Changes({ root, cwd, run, onClose }: ChangesProps) {
  const [together, setTogether] = useState(false)
  const shown = useRepository(root, cwd, () => setTogether(true))
  return shown && (
    <>
      <CheckoutChanges key={shown.cwd} root={root} cwd={shown.cwd} run={run} onClose={onClose}>{shown.select}</CheckoutChanges>
      {together && <AllRepositories at={{ root, cwd }} repositories={shown.all} onClose={() => setTogether(false)} />}
    </>
  )
}

function CheckoutChanges({ root, cwd, run, onClose, children }: ChangesProps & { children: React.ReactNode }) {
  const at = useMemo((): Checkout => ({ root, cwd }), [root, cwd])
  const [against, setAgainst] = useState<Against | null>(null)
  const { value: changes, error } = useLiveState(live.review.changes, { root, cwd, run, against: against?.rev ?? null })
  const notes = useLive(live.review.notes, at) ?? NONE
  const steps = useSteps(at, run, changes)
  const view = useRef<FileViewHandle>(null)
  const list = useRef<HTMLDivElement>(null)
  const [picked, setPicked] = useState<ChangeRow | null>(null)

  const folders = usePrefs((prefs) => prefs.diff.folders)
  const groups = useMemo(() => groupsOf(changes?.rows ?? NONE, changes?.authors ?? NONE, run, folders), [changes?.rows, changes?.authors, run, folders])
  const rows = useMemo(() => groups.flatMap(([, files]) => files), [groups])
  const current = useCurrent(rows, picked)
  const counts = useMemo(() => totals(rows), [rows])
  const notesByFile = useMemo(() => new Map([...Map.groupBy(notes.filter(({ resolved }) => !resolved), ({ path }) => path)].map(([path, of]) => [path, of.length])), [notes])

  const stage = useCallback((files: readonly ChangeRow[], on: boolean) => {
    const paths = files.flatMap(({ path, old_path }) => (old_path ? [old_path, path] : [path]))
    void attempt(() => (on ? api.review.stage(at, paths) : api.review.unstage(at, paths)))
  }, [at])
  const discard = useCallback(async (files: readonly ChangeRow[]) => {
    const undo = await attempt(() => api.review.discard(at, files.map(({ path }) => path)))
    if (undo) tellDone(files.length === 1 ? t('review.discarded', { name: files[0]!.path }) : t('review.discarded_n', { n: files.length }), undo)
  }, [at])
  const setViewed = useCallback((row: ChangeRow, viewed: boolean) => {
    void attempt(() => api.review.setViewed(at, row.path, viewed))
    // On to the next one that was not looked at.
    if (viewed) setPicked((now) => {
      const from = rows.findIndex((other) => keyOf(other) === keyOf(row))
      return [...rows.slice(from + 1), ...rows.slice(0, Math.max(0, from))].find((other) => !other.viewed) ?? now
    })
  }, [at, rows])
  const open = useCallback(({ path }: ChangeRow, line?: number) => goTo({ place: 'code', file: cwd === root ? path : `${changes?.cwd ?? cwd}/${path}`, ...(line && { line }) }, root), [root, cwd, changes?.cwd])
  const [menu, openMenu] = useContextMenu<ChangeRow>((row) => (
    <>
      <MenuItem icon="code" onClick={() => open(row)}>{t('sc.open_file')}</MenuItem>
      {canStage(row) && <MenuItem icon={row.part === 'staged' ? 'minus' : 'plus'} onClick={() => stage([row], row.part !== 'staged')}>{t(row.part === 'staged' ? 'sc.unstage' : 'sc.stage')}</MenuItem>}
      <MenuItem icon={row.viewed ? 'eye-off' : 'check'} onClick={() => setViewed(row, !row.viewed)}>{t(row.viewed ? 'review.not_viewed' : 'review.viewed')}</MenuItem>
      <MenuLine />
      <MenuItem icon="clipboard-copy" onClick={() => void navigator.clipboard.writeText(row.path)}>{t('sc.copy_rel_path')}</MenuItem>
      <MenuItem onClick={() => void navigator.clipboard.writeText(fullPath(changes?.cwd ?? cwd, row.path))}>{t('sc.copy_path')}</MenuItem>
      {canDiscard(row) && <><MenuLine /><MenuItem icon="undo-2" danger onClick={() => void discard([row])}>{t('sc.discard')}</MenuItem></>}
    </>
  ))
  const does = useMemo((): FileActions => ({ pick: setPicked, stage, discard: (files) => void discard(files), setViewed, menu: openMenu, open }), [stage, discard, setViewed, openMenu, open])

  return (
    <section
      className={styles.panel} aria-label={t('changes.title')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onClose && !event.defaultPrevented) onClose()
        if (event.key === 'F7') view.current?.step(event.shiftKey ? -1 : 1)
      }}
    >
      <header className={styles.head}>
        <b>{t('changes.title')}</b>
        <LineCounts {...counts} tip={counts.tip} />
        {children}
        {against && <span className={styles.against}><span className="cut">{t('diff.compare_with', { ref: against.name })}</span><IconButton icon="x" size={18} iconSize={11} tip={t('review.compare_usual')} onClick={() => setAgainst(null)} /></span>}
        <span className="grow" />
        <MoreMenu at={at} run={run} changes={changes} steps={steps} against={against} setAgainst={setAgainst} />
        {onClose && <IconButton icon="x" tip={t('common.close')} onClick={onClose} />}
      </header>
      {error && !changes ? <Problem at={at} kind={error.kind} message={error.message} /> : changes && (
        <>
          {rows.length === 0 ? <Empty icon="circle-check" title={t(against ? 'review.same' : changes.upstream?.ahead ? 'review.all_committed' : 'review.nothing')} hint={against || changes.upstream?.ahead ? undefined : t('review.nothing_hint')} /> : (
            <div className={styles.body} ref={list}>
              <Files groups={groups} folders={folders} authors={changes.authors} current={current} notes={notesByFile} does={does} enter={() => view.current?.focus()} />
              <div className={styles.view}>
                {current && <FileView key={`${keyOf(current)} ${against?.rev ?? ''}`} ref={view} at={at} run={run} against={against?.rev ?? null} row={current} notes={notes} does={does} next={() => setViewed(current, true)} back={() => list.current?.querySelector<HTMLElement>('[role=listbox]')?.focus()} />}
              </div>
            </div>
          )}
          {changes.cut > 0 && <div className={styles.bar}>{t('review.cut', { n: changes.cut })}</div>}
          <NotesBar at={at} run={run} notes={notes} show={(note) => setPicked(rows.find(({ path }) => path === note.path) ?? null)} />
          <Foot at={at} run={run} changes={changes} steps={steps} />
        </>
      )}
      {steps.dialog}
      {menu}
    </section>
  )
}
const NONE: readonly never[] = []

/**
 * The file on screen, until the user picks another. When it is staged or committed it is still the one shown, but what is left of it in
 * the same part comes first; when it is gone, the one that took its place in the list is shown.
 */
function useCurrent(rows: readonly ChangeRow[], picked: ChangeRow | null): ChangeRow | null {
  const last = useRef<{ row: ChangeRow; at: number } | null>(null)
  const wanted = picked ?? last.current?.row
  const find = (is: (row: ChangeRow) => boolean): number => (wanted ? rows.findIndex(is) : -1)
  const same = find((row) => keyOf(row) === keyOf(wanted!))
  const elsewhere = same >= 0 ? same : find(({ path }) => path === wanted!.path)
  const first = rows.findIndex(({ viewed }) => !viewed)
  const at = elsewhere >= 0 ? elsewhere : last.current ? Math.min(last.current.at, rows.length - 1) : Math.max(0, first)
  const row = rows[at] ?? null
  useEffect(() => void (last.current = row && { row, at }), [row, at])
  return row
}

/** The lines of all files, and in words how many of them are tests and generated. */
function totals(rows: readonly ChangeRow[]): { added: number; removed: number; tip?: string } {
  const totals = sumLineTotals(rows)
  const { total, tests, generated } = totals
  const parts = ([['sc.source', LineTotals.source(totals)], ['sc.tests', tests], ['sc.generated', generated]] as const).filter(([, { added, removed }]) => added + removed > 0)
  if (parts.length < 2) return total
  return { ...total, tip: parts.map(([name, { added, removed }]) => `${t(name)}  +${added} −${removed}`).join('\n') }
}

/** Why there is nothing to show, and what helps. */
export function Problem({ at, kind, message }: { at: Checkout; kind: string | null; message: string }) {
  if (kind === 'not_trusted') return <Empty icon="shield" title={t('review.not_trusted')} hint={t('git.trust_hint')}><Button onClick={() => void askTrust(at.root)}>{t('git.trust_action')}</Button></Empty>
  if (kind === 'no_repository') return <Empty icon="git-branch" title={t('git.not_repo')} hint={t('review.not_repo_hint')}><Button onClick={() => void attempt(() => api.review.init(at.root))}>{t('review.init')}</Button></Empty>
  if (kind === 'not_started') return <NoGit />
  return <Empty icon="circle-alert" title={t('review.no_git')} hint={message} />
}
