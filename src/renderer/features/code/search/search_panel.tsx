import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from 'react'
import type { ReplaceIn } from '../../../../core/search'
import { Button, IconButton } from '../../../kit/button'
import { Field } from '../../../kit/field'
import { Fold } from '../../../kit/fold'
import { FileIcon, FolderIcon } from '../../../kit/file_icons/file_icon'
import { Icon } from '../../../kit/icon'
import { VirtualList } from '../../../kit/list'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { openFile, setCode } from '../code_state'
import { TextToggle } from '../editor/text_toggle'
import { folderOf, nameOf } from '../kinds'
import styles from './search.module.css'
import { parts, type ResultRow, useRows, useSearch } from './search_results'
import { setSearchForm, useSearchAsked, useSearchForm } from './search_state'

const ROW = 26

/** Finds text in the project's files, and replaces it. */
export function SearchPanel({ root }: { root: string }) {
  const form = useSearchForm(root)
  const asked = useSearchAsked((state) => state.times)
  const [again, setAgain] = useState(0)
  const results = useSearch(root, form, again)
  const rows = useRows(results.files, form.folded)
  const [picked, setPicked] = useState(-1)
  const [working, setWorking] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const set = (change: Parameters<typeof setSearchForm>[1]): void => setSearchForm(root, change)

  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [asked])
  useEffect(() => void setPicked(-1), [results.query])

  const fold = (path: string): void => {
    const folded = new Set(form.folded)
    if (!folded.delete(path)) folded.add(path)
    set({ folded })
  }
  const show = (row: ResultRow | undefined, focus: boolean): void => {
    if (!row) return
    if (row.kind === 'file') return fold(row.file.path)
    openFile(root, row.file.path, { line: row.match.line, column: row.match.start + 1, focus })
  }
  /** The middle button gives a file a tab of its own, as in the tree. */
  const middle = (row: ResultRow) => ({
    onMouseDown: (event: MouseEvent): void => { if (event.button === 1) event.preventDefault() },
    onAuxClick: (event: MouseEvent): void => {
      if (event.button === 1) openFile(root, row.file.path, { newTab: true, ...(row.kind === 'match' && { line: row.match.line, column: row.match.start + 1 }) })
    }
  })
  const replace = async (files: ReplaceIn[]): Promise<void> => {
    if (!results.query) return
    setWorking(true)
    const done = await attempt(() => api.fileSearch.replace(results.query!, files, form.replace), t('search.replace_failed'))
    setWorking(false)
    if (!done) return
    const { undo } = done
    toast({
      id: 'code replaced', title: t(done.matches === 1 ? 'search.replaced_one' : 'search.replaced', { n: done.matches, files: done.files }), tone: done.failed.length ? 'err' : 'ok', stay: 10_000,
      detail: done.failed.length ? t('search.not_replaced', { files: done.failed.join(', ') }) : undefined,
      ...(undo !== null && { actions: [{ label: t('code.undo'), run: () => void attempt(async () => {
        await api.files.undo(undo)
        setAgain((n) => n + 1)
      }) }] })
    })
    setAgain((n) => n + 1)
  }
  const byKey = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') setCode(root, { panel: 'files' })
    else if (event.key === 'ArrowDown') setPicked(Math.min(rows.length - 1, picked + 1))
    else if (event.key === 'ArrowUp') setPicked(Math.max(-1, picked - 1))
    else if (event.key === 'Enter' && (event.target as Element) === field.current) picked < 0 ? setAgain((n) => n + 1) : show(rows[picked], true)
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  const { files, total, truncated, done, error, query } = results
  const matches = done ? total : files.reduce((sum, file) => sum + file.matches.length, 0)
  const said = error ? '' : !query ? '' : !done && !files.length ? t('search.searching') : !files.length ? t('search.none')
    : files.length === 1 ? t(matches === 1 ? 'search.count_one_one' : 'search.count_one', { n: matches }) : t('search.count', { n: matches, files: files.length })
  const lines = (match: { line: number }[]): number[] => [...new Set(match.map(({ line }) => line))]
  return (
    <div className={styles.panel} onKeyDown={byKey} data-testid="search-panel">
      <div className={styles.form}>
        <div className={styles.fields}>
          <IconButton icon={form.replaces ? 'chevron-down' : 'chevron-right'} size={20} iconSize={12} tip={t('search.replace_toggle')} aria-expanded={form.replaces} onClick={() => set({ replaces: !form.replaces })} />
          <div>
            <Field
              ref={field} small value={form.query} invalid={error !== null} onChange={(text) => set({ query: text })} placeholder={t('search.placeholder')} aria-label={t('search.placeholder')} data-testid="search-text"
              end={<>
                <TextToggle on={form.case_sensitive} label="Aa" tip={t('search.case')} onChange={(on) => set({ case_sensitive: on })} />
                <TextToggle on={form.whole_word} label="ab" underlined tip={t('search.word')} onChange={(on) => set({ whole_word: on })} />
                <TextToggle on={form.regex} label=".*" tip={t('search.regex')} onChange={(on) => set({ regex: on })} />
              </>}
            />
            <Fold open={form.replaces}>
              <Field
                small value={form.replace} onChange={(text) => set({ replace: text })} placeholder={t('search.replace')} aria-label={t('search.replace')} data-testid="search-replace"
                end={<IconButton icon="replace" size={22} iconSize={13} tip={t('search.replace_everywhere')} disabled={!files.length || !done || working} onClick={() => void replace(files.map(({ path }) => ({ path, lines: null })))} />}
              />
            </Fold>
          </div>
        </div>
        <div className={styles.where}>
          {form.scope && (
            <span className={styles.scope}><FolderIcon path={form.scope} size={14} /><span className="cut" data-tip={form.scope} data-tip-when="cut">{form.scope}</span><IconButton icon="x" size={18} iconSize={11} tip={t('search.all_files')} onClick={() => set({ scope: '' })} /></span>
          )}
          <button type="button" className={styles.filters} aria-expanded={form.filters} data-on={Boolean(form.include || form.exclude) || undefined} onClick={() => set({ filters: !form.filters })}><Icon name="list-filter" size={12} />{t('search.filters')}</button>
        </div>
        <Fold open={form.filters} className={styles.globs}>
          <Field small value={form.include} onChange={(text) => set({ include: text })} placeholder={t('search.include')} aria-label={t('search.include')} />
          <Field small value={form.exclude} onChange={(text) => set({ exclude: text })} placeholder={t('search.exclude')} aria-label={t('search.exclude')} />
        </Fold>
      </div>
      {error ? <p role="alert" className={styles.wrong}>{error.message}</p> : said && <p role="status" className={styles.said} data-testid="search-status">{said}{truncated && ` · ${t('search.truncated')}`}</p>}
      <VirtualList folds items={rows} keyOf={(row, i) => (row.kind === 'file' ? row.file.path : `${row.file.path} ${row.match.line}:${row.match.start} ${i}`)} rowHeight={ROW} active={picked} className={styles.results} label={t('search.title')}>
        {(row, i) => row.kind === 'file' ? (
          <div className={styles.file} data-picked={i === picked || undefined} {...middle(row)} onClick={() => { setPicked(i); fold(row.file.path) }} data-testid="search-file">
            <Icon name={row.folded ? 'chevron-right' : 'chevron-down'} size={12} />
            <FileIcon path={row.file.path} size={14} />
            <span className={styles.name} data-tip={row.file.path}>{nameOf(row.file.path)}<small>{folderOf(row.file.path)}</small></span>
            {form.replaces && <IconButton icon="replace" size={20} iconSize={12} className={styles.act} tip={t('search.replace_file')} disabled={working} onClick={(event) => { event.stopPropagation(); void replace([{ path: row.file.path, lines: null }]) }} />}
            <span className={styles.count}>{row.file.matches.length}</span>
          </div>
        ) : (
          <div className={styles.match} data-picked={i === picked || undefined} {...middle(row)} onClick={() => { setPicked(i); show(row, false) }} onDoubleClick={() => show(row, true)} data-tip={row.match.text.trim()} data-tip-when="cut" data-testid="search-match">
            <Match row={row} replacement={form.replaces && !form.regex ? form.replace : null} />
            {form.replaces && <IconButton icon="replace" size={20} iconSize={12} className={styles.act} tip={t('search.replace_line')} disabled={working} onClick={(event) => { event.stopPropagation(); void replace([{ path: row.file.path, lines: lines([row.match]) }]) }} />}
          </div>
        )}
      </VirtualList>
      {query && done && !error && !files.length && form.scope && <div className={styles.elsewhere}><Button small onClick={() => set({ scope: '' })}>{t('search.all_files')}</Button></div>}
    </div>
  )
}

/** A found line with its match marked, and what would stand there instead. */
function Match({ row: { match }, replacement }: { row: Extract<ResultRow, { kind: 'match' }>; replacement: string | null }) {
  const [before, found, after] = parts(match)
  return <code className="cut grow">{before}<mark data-old={replacement ? '' : undefined}>{found}</mark>{replacement && <ins>{replacement}</ins>}{after}</code>
}
