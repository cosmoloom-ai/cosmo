import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import type { DiffLine } from '../../../core/git'
import type { FileDiff } from '../../../shared/review'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { VirtualList } from '../../kit/list'
import { t } from '../../lib/i18n'
import { type DiffHandle, DiffView } from '../diff/diff_view'
import { LineCounts } from '../review/counts'
import { iconOf, PathName } from '../review/files'
import styles from './git.module.css'

export interface FileOf {
  path: string
  old_path?: string | null
  code: string
  added: number
  removed: number
  viewed?: boolean
}

interface FilesDiffProps {
  files: readonly FileOf[]
  /** The diff of one of them. */
  load: (file: FileOf) => Promise<DiffLine[]>
  setViewed?: (file: FileOf, viewed: boolean) => void
}

const ROW = 30
/** Diffs that were looked at stay for going back and forth. */
const KEPT = 20

/** The files of a commit, a comparison or a pull request, with the diff of the picked one. */
export function FilesDiff({ files, load, setViewed }: FilesDiffProps) {
  const [picked, setPicked] = useState<string | null>(null)
  const [diffs, setDiffs] = useState<ReadonlyMap<string, FileDiff | string>>(new Map())
  const view = useRef<DiffHandle>(null)
  const latest = useRef(load)
  latest.current = load
  const at = Math.max(0, files.findIndex(({ path }) => path === picked))
  const file = files[at]
  const path = file?.path
  const shown = path === undefined ? undefined : diffs.get(path)
  useEffect(() => {
    if (!file || shown !== undefined) return
    let gone = false
    const keep = (value: FileDiff | string): void => {
      if (!gone) setDiffs((now) => new Map([...now, [file.path, value] as const].slice(-KEPT)))
    }
    latest.current(file).then((lines) => keep(diffOf(file, lines)), (error: Error) => keep(error.message))
    return () => void (gone = true)
  }, [file, shown])

  const press = (event: KeyboardEvent): void => {
    if (event.target !== event.currentTarget) return
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 }[event.key]
    if (to !== undefined && files[to]) setPicked(files[to].path)
    else if (event.key === 'Enter') view.current?.focus()
    else if (event.key === ' ' && file && setViewed) setViewed(file, !file.viewed)
    else return
    event.preventDefault()
  }
  if (!file) return <div className={styles.quiet}>{t('review.same')}</div>
  return (
    <div className={styles.files}>
      <div className={styles.fileSide}>
        {setViewed && <div className={styles.viewed} role="status">{t('pr.viewed_n', { n: files.filter(({ viewed }) => viewed).length, total: files.length })}</div>}
        <div className={styles.fileList} role="listbox" tabIndex={0} aria-label={t('pr.files')} style={{ height: files.length * ROW + 8 }} onKeyDown={press}>
          <VirtualList items={files} keyOf={(one) => one.path} rowHeight={ROW} active={at}>
            {(one) => (
              <div role="option" aria-selected={one === file} aria-label={one.path} className={styles.fileRow} data-viewed={one.viewed || undefined} onClick={() => setPicked(one.path)}>
                <Icon name={one.viewed ? 'check' : iconOf({ code: one.code, part: 'committed' })} size={14} />
                <PathName path={one.path} gone={one.code.includes('D')} />
                <LineCounts added={one.added} removed={one.removed} />
                {setViewed && <IconButton icon={one.viewed ? 'eye-off' : 'check'} size={22} iconSize={12} tip={t(one.viewed ? 'review.not_viewed' : 'review.viewed')} onClick={(event) => (event.stopPropagation(), setViewed(one, !one.viewed))} />}
              </div>
            )}
          </VirtualList>
        </div>
      </div>
      <div className={styles.fileView}>
        {typeof shown === 'string' ? <div className={styles.quiet}>{shown}</div> : shown && <DiffView key={file.path} ref={view} diff={shown} />}
      </div>
    </div>
  )
}

/** A diff that only shows: nothing in it can be staged. */
const diffOf = ({ path, old_path }: FileOf, lines: DiffLine[]): FileDiff => ({
  path, old_path: old_path ?? lines.find(({ kind, text }) => kind === 'meta' && text.startsWith('rename from '))?.text.slice('rename from '.length) ?? null, kind: lines.some(({ kind }) => kind === 'added' || kind === 'removed') ? 'text' : lines.some(({ text }) => /^Binary files|^GIT binary/.test(text)) ? 'binary' : 'same',
  picture: false, lines, stamp: '', marks: null, authors: [], partial: false
})
