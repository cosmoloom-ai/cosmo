import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { parseTarget } from '../../../../core/files/quick_open'
import { parseChord, showChord } from '../../../../shared/chord'
import type { OverlayProps } from '../../../app/overlays'
import { Dialog } from '../../../kit/dialog'
import { Field } from '../../../kit/field'
import { Icon } from '../../../kit/icon'
import { VirtualList } from '../../../kit/list'
import { Muted, SectionLabel } from '../../../kit/text'
import { MAC } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { live, useLive } from '../../../lib/ipc'
import { goTo, useNav, useRoot } from '../../../lib/nav'
import { loadCode, openBeside, openFile, useCode } from '../code_state'
import { openDoc } from '../doc'
import { showLine } from '../editor/go_to_line'
import { folderOf, nameOf } from '../kinds'
import { iconOf } from '../tree/file_icon'
import styles from './quick_open.module.css'

type Row = { path: string; ignored: boolean } | { title: string }
const ROW = 34
const TITLE = 28
/** Rows in view at once. */
const MOST = 11

/** The keys that open a file beside the one on screen. */
const BESIDE = showChord(parseChord('Mod+Enter'), MAC)

/** `:12` or `:12:4`: a place in the file on screen. */
const placeHere = (query: string): [line: number, column: number] | null => {
  const [, line, column] = /^\s*:(\d+)(?::(\d+))?\s*$/.exec(query) ?? []
  return line ? [Number(line), Number(column ?? 1)] : null
}

/** Opens a file of the project by its name. */
export default function QuickOpen({ onClose }: OverlayProps<'quickOpen'>) {
  const root = useRoot()
  return root ? <Open key={root} root={root} onClose={onClose} /> : null
}

function Open({ root, onClose }: { root: string; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState(0)
  const recent = useCode(root, (code) => code.recent)
  const ready = useCode(root, (code) => code.ready)
  useEffect(() => void loadCode(root), [root])
  const here = placeHere(query)
  const active = useCode(root, (code) => code.tabs.find(({ id }) => id === code.active)?.path ?? null)
  const target = parseTarget(query)
  const found = useLive(live.fileSearch.names, ready && !here ? { root, query: target.path, recent: [...recent] } : null)
  // The last list stays until the next one is there: nothing flickers while typing.
  const last = useRef(found)
  if (found) last.current = found
  const list = here ? undefined : (found ?? last.current)

  const rows = useMemo<Row[]>(() => (list ? [...list.files.map((path) => ({ path, ignored: false })), ...(list.ignored.length ? [{ title: t('quick_open.ignored') }] : []), ...list.ignored.map((path) => ({ path, ignored: true }))] : []), [list])
  const at = Math.min(picked, rows.length - 1)
  const step = (by: 1 | -1): void => {
    let next = at
    do next = (next + by + rows.length) % rows.length
    while (rows[next] && 'title' in rows[next]!)
    setPicked(next)
  }
  const open = (row: Row | undefined, event: { metaKey: boolean; ctrlKey: boolean }): void => {
    if (here && active) {
      onClose()
      const doc = openDoc(root, active)
      if (doc) showLine(doc, ...here)
      window.setTimeout(() => doc?.view?.focus())
      return
    }
    if (!row || 'title' in row) return
    onClose()
    const show = (MAC ? event.metaKey : event.ctrlKey) ? openBeside : openFile
    show(root, row.path, { keep: true, focus: true, ...(target.line && { line: target.line, column: target.column ?? 1 }) })
    if (useNav.getState().pages[root]?.place !== 'code') goTo(useNav.getState().last[`code ${root}`] ?? { place: 'code' }, root)
  }
  const byKey = (event: KeyboardEvent): void => {
    if (!rows.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    step(event.key === 'ArrowDown' ? 1 : -1)
  }
  /** Enter was pressed before the list for what is written came: the first of that one opens then, and nothing of the old list. */
  const [waiting, setWaiting] = useState<{ metaKey: boolean; ctrlKey: boolean } | null>(null)
  useEffect(() => {
    if (!waiting || !found) return
    setWaiting(null)
    open(rows[at], waiting)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, found])
  const height = rows.reduce((sum, row) => sum + ('title' in row ? TITLE : ROW), 0)
  return (
    <Dialog name={t('code.open_file')} width={620} top={110} onClose={onClose}>
      <div className={styles.field}>
        <Field autoFocus bare icon="search" value={query} onChange={(text) => { setQuery(text); setPicked(0); setWaiting(null) }} onKeyDown={byKey} onEnter={({ metaKey, ctrlKey }) => (found || here ? open(rows[at], { metaKey, ctrlKey }) : setWaiting({ metaKey, ctrlKey }))} placeholder={t('quick_open.placeholder')} aria-label={t('quick_open.placeholder')} data-testid="quick-open" />
      </div>
      {here ? <Muted className={styles.none}>{active ? t('quick_open.go_to_line', { n: here[0], file: nameOf(active) }) : t('quick_open.no_file')}</Muted>
        : rows.length > 0 ? (
          <VirtualList items={rows} keyOf={(row) => ('title' in row ? row.title : row.path)} rowHeight={(row) => ('title' in row ? TITLE : ROW)} active={at} role="listbox" label={t('code.open_file')} className={styles.list} style={{ height: Math.min(height, ROW * MOST) + 12 }}>
            {(row, i) => 'title' in row ? <SectionLabel className={styles.title}>{row.title}</SectionLabel> : (
              <button type="button" tabIndex={-1} role="option" aria-selected={i === at} className={styles.row} data-ignored={row.ignored || undefined} data-tip={row.path} data-tip-when="cut" onPointerMove={() => i !== picked && setPicked(i)} onClick={(event) => open(row, event)} data-testid="quick-open-row">
                <Icon name={iconOf(row.path)} size={14} />
                <span className={styles.name}>{nameOf(row.path)}</span>
                <span className={styles.folder}><bdi>{folderOf(row.path)}</bdi></span>
                {i === at && active && <span className={styles.beside}><kbd>{BESIDE}</kbd>{t('quick_open.beside')}</span>}
              </button>
            )}
          </VirtualList>
        ) : list && <Muted className={styles.none}>{t(list.reading ? 'quick_open.reading' : 'quick_open.none')}</Muted>}
    </Dialog>
  )
}

