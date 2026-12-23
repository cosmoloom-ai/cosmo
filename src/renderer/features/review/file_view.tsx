import { type Ref, useImperativeHandle, useMemo, useRef } from 'react'
import type { Note } from '../../../core/review_notes'
import type { ChangeRow, Checkout, DiffKey, FileDiff, Picked } from '../../../shared/review'
import { IconButton } from '../../kit/button'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLiveState } from '../../lib/ipc'
import { usePrefs } from '../../lib/prefs'
import { type BlockTool, type DiffHandle, DiffView } from '../diff/diff_view'
import { ConflictView } from './conflict_view'
import { type FileActions, iconOf, PathName } from './files'
import { NoteBox, NoteCard } from './notes'
import styles from './review.module.css'
import { tellDone } from './steps'

interface FileViewProps {
  at: Checkout
  run: string | null
  against: string | null
  row: ChangeRow
  notes: readonly Note[]
  does: FileActions
  /** This file is done: on to the next one. */
  next: () => void
  /** Gives the keyboard back to the list. */
  back: () => void
  ref: Ref<FileViewHandle>
}

export interface FileViewHandle {
  step: (by: 1 | -1) => void
  focus: () => void
}

/** The picked file: its changes, or its conflicts. */
export function FileView({ at, run, against, row, notes, does, next, back, ref }: FileViewProps) {
  const { root, cwd } = at
  const { part, path, old_path, code } = row
  const isConflict = part === 'conflict'
  const key = useMemo((): DiffKey => ({ root, cwd, run, against, part, path, old_path, code }), [root, cwd, run, against, part, path, old_path, code])
  const { value, error } = useLiveState(live.review.diff, isConflict ? null : key)
  const diff = useSettled(value, row, error !== undefined && error !== null)
  const always = usePrefs((prefs) => prefs.diff.authors)
  const view = useRef<DiffHandle>(null)
  useImperativeHandle(ref, () => ({ step: (by) => void view.current?.step(by), focus: () => view.current?.focus() }))

  const stamp = diff?.stamp
  const partial = diff?.partial ?? false
  const tools = useMemo((): BlockTool[] => {
    if (!partial || stamp === undefined) return []
    const apply = async (picked: Picked, to: 'stage' | 'unstage' | 'discard'): Promise<void> => {
      const undo = await attempt(() => api.review.applyLines(key, stamp, picked, to))
      if (undo) tellDone(t('review.lines_discarded'), undo)
    }
    if (part === 'staged') return [{ label: t('sc.unstage'), icon: 'minus', run: (picked) => void apply(picked, 'unstage') }]
    return [{ label: t('review.discard'), icon: 'undo-2', run: (picked) => void apply(picked, 'discard') }, { label: t('sc.stage'), icon: 'plus', run: (picked) => void apply(picked, 'stage') }]
  }, [key, part, partial, stamp])
  const mine = useMemo(() => notes.filter((note) => note.path === path), [notes, path])

  return (
    <>
      <div className={styles.fileHead}>
        {old_path ? <span className="cut" data-tip={`${old_path} → ${path}`} data-tip-when="cut">{old_path} → {path}</span> : <PathName path={path} gone={iconOf(row) === 'file-x'} />}
        {!isConflict && diff?.kind === 'text' && (
          <>
            <IconButton icon="chevron-up" size={24} tip={t('diff.prev_change')} onClick={() => view.current?.step(-1)} />
            <IconButton icon="chevron-down" size={24} tip={t('diff.next_change')} onClick={() => view.current?.step(1)} />
          </>
        )}
        <IconButton icon="code" size={24} iconSize={13} tip={t('sc.open_file')} onClick={() => does.open(row)} />
        <IconButton icon="check" size={24} iconSize={13} pressed={row.viewed} tip={t(row.viewed ? 'review.not_viewed' : 'review.viewed_next')} onClick={() => (row.viewed ? does.setViewed(row, false) : next())} />
      </div>
      <div
        className={styles.place}
        onKeyDown={(event) => {
          // From the lines back to the list first; the panel closes on the next one.
          if (event.key !== 'Escape' || event.defaultPrevented) return
          event.preventDefault()
          back()
        }}
      >
        {isConflict ? <ConflictView at={at} row={row} />
          : diff ? (
            <DiffView
              ref={view} diff={diff} tools={tools} showAuthors={(diff.marks !== null && diff.authors.length > 1) || always}
              loadLines={() => api.review.lines(key)} loadPicture={(side) => api.review.picture(key, side)}
              notes={mine} note={(id) => <NoteCard at={at} note={mine.find((note) => note.id === id)!} />}
              box={(pick, done) => <NoteBox at={at} run={run} path={path} pick={pick} tools={tools} done={done} />}
            />
          ) : error && <div className={styles.context}>{error.message}</div>}
      </div>
    </>
  )
}

/**
 * A file that is staged, or was a moment ago, is known to the list and to its diff at different moments: until both say the same, the
 * lines stay as they were.
 */
function useSettled(diff: FileDiff | undefined, row: ChangeRow, failed: boolean): FileDiff | undefined {
  const last = useRef(diff)
  if (diff && !(diff.kind === 'same' && row.added + row.removed > 0)) last.current = diff
  return !failed && last.current?.path === row.path ? last.current : undefined
}
