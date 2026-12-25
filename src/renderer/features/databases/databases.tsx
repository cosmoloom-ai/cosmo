import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Table } from '../../../core/csv'
import { CELL_CHARS, type DatabaseInfo, type RowsRequest, type TableRow, type TableRows } from '../../../shared/databases'
import { PageHead } from '../../app/page_head'
import { IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { bytes, whole } from '../../lib/format'
import { currentLocale, t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { type CellAt, TableGrid } from '../code/viewers/table_grid'
import styles from './databases.module.css'

/** Rows that are read at a time. */
const PAGE = 500
const TYPING_MS = 180
/** Of a long value; to copy it takes all of it. */
const SHOWN_CHARS = 200_000

const NOWHERE: CellAt = { row: -1, column: 0 }

interface Place {
  name: string
  table: string
}

/** What Cosmo keeps about a project, as it lies in its databases: to look into, not to change. */
export default function Databases({ head, root }: { head: ReactNode; root: string }) {
  const [list, setList] = useState<DatabaseInfo[] | null>(null)
  const [picked, setPicked] = useState<Place | null>(null)
  const [busy, setBusy] = useState(true)
  /** Counts how often it was read: the rows are read again with the list. */
  const [round, setRound] = useState(0)

  const load = useCallback(async (): Promise<void> => {
    setBusy(true)
    const found = await attempt(() => api.databases.list(root))
    setBusy(false)
    if (!found) return
    setList(found)
    setRound((n) => n + 1)
  }, [root])
  useEffect(() => void load(), [load])

  const places = (list ?? []).flatMap(({ name, tables }) => tables.map((table) => ({ name, table: table.name })))
  const shown = places.find(({ name, table }) => name === picked?.name && table === picked.table) ?? places[0]
  return (
    <>
      <PageHead controls={<IconButton icon="refresh-cw" tip={t('usage.reload')} aria-busy={busy} disabled={busy} onClick={load} />}>{head}</PageHead>
      {!list ? busy && <div className={styles.none}><Busy>{t('databases.reading')}</Busy></div>
        : list.length === 0 ? <div className={styles.none}><Empty icon="database" title={t('databases.none')} hint={t('databases.none_hint')} /></div> : (
          <div className={styles.view}>
            <nav className={styles.list} aria-label={t('home.view.database')}>
              {list.map(({ name, bytes: size, tables, error }) => (
                <section key={name}>
                  <h2><Icon name="database" size={13} /><span className="cut" data-tip={name} data-tip-when="cut">{name}</span><small>{bytes(size)}</small></h2>
                  {error && <p role="alert">{t('databases.unreadable', { why: error })}</p>}
                  {tables.map((table) => (
                    <button key={table.name} type="button" className={styles.item} aria-current={shown?.name === name && shown.table === table.name ? 'page' : undefined} onClick={() => setPicked({ name, table: table.name })}>
                      <Icon name="table" size={13} /><span className="cut">{table.name}</span><small>{whole(table.rows)}</small>
                    </button>
                  ))}
                </section>
              ))}
            </nav>
            {shown && <Rows key={`${shown.name} ${shown.table}`} root={root} place={shown} round={round} />}
          </div>
        )}
    </>
  )
}

/** The rows of a table, more of them as one scrolls, and under them the whole of the cell that is picked. */
function Rows({ root, place: { name, table }, round }: { root: string; place: Place; round: number }) {
  const [typed, setTyped] = useState('')
  const [find, setFind] = useState('')
  const [sort, setSort] = useState<{ column: number; direction: 'up' | 'down' } | null>(null)
  const [read, setRead] = useState<TableRows | null>(null)
  const [at, setAt] = useState(NOWHERE)
  /** The question asked last: an answer to an older one comes too late. */
  const asked = useRef(0)
  const loading = useRef(false)
  const latest = useRef(read)
  latest.current = read

  useEffect(() => {
    const timer = setTimeout(() => setFind(typed.trim()), typed ? TYPING_MS : 0)
    return () => clearTimeout(timer)
  }, [typed])

  const ask = useCallback(async (from: number, most: number): Promise<void> => {
    const mine = ++asked.current
    loading.current = true
    const column = sort && latest.current?.columns[sort.column]
    const request: RowsRequest = { table, from, most, find, sort: column ? { column, down: sort.direction === 'down' } : null }
    const next = await attempt(() => api.databases.rows(root, name, request))
    if (mine !== asked.current) return
    loading.current = false
    if (next) setRead((before) => (from > 0 && before ? { ...next, rows: [...before.rows, ...next.rows] } : next))
  }, [root, name, table, find, sort])
  // Read again, it keeps its place; another order or other words begin at the top.
  const question = useRef(ask)
  useEffect(() => {
    const isSame = question.current === ask
    question.current = ask
    if (!isSame) setAt(NOWHERE)
    void ask(0, isSame ? Math.max(PAGE, latest.current?.rows.length ?? 0) : PAGE)
  }, [ask, round])
  const more = useCallback((): void => {
    const now = latest.current
    if (now && !loading.current && now.rows.length < now.total) void ask(now.rows.length, PAGE)
  }, [ask])

  const grid = useMemo((): Table | null => read && { delimiter: ',', bom: false, final_newline: false, rows: [read.columns, ...read.rows.map(({ cells }) => cells.map((cell) => cell ?? ''))].map((cells) => ({ cells, source: null, eol: '' })) }, [read])
  const row = at.row > 0 ? read?.rows[at.row - 1] : undefined
  const column = read?.columns[at.column]
  return (
    <div className={styles.pane}>
      <div className={styles.bar}>
        <b className="cut">{table}</b>
        {read && <small role="status">{t(read.total === 1 ? 'databases.rows_one' : 'databases.rows', { n: whole(read.total) })}</small>}
        <span className="grow" />
        <Field small icon="search" value={typed} onChange={setTyped} onEscape={typed ? () => setTyped('') : undefined} aria-label={t('databases.find')} placeholder={t('databases.find')} />
      </div>
      {read && grid && (read.rows.length > 0
        ? <TableGrid
            table={grid} order={null} columns={read.columns.length} at={at} readOnly sort={sort} onAt={setAt} onEnd={more}
            onSort={(next) => setSort(sort?.column !== next ? { column: next, direction: 'up' } : sort.direction === 'up' ? { column: next, direction: 'down' } : null)}
          />
        : <div className={styles.none}><Empty icon="table" title={t(find ? 'databases.no_match' : 'databases.no_rows')} /></div>)}
      {row && column !== undefined && <Value root={root} place={{ name, table }} column={column} row={row} cell={row.cells[at.column] ?? null} onClose={() => setAt(NOWHERE)} />}
    </div>
  )
}

/** The whole of a cell: JSON in lines, and a time as a date. */
function Value({ root, place: { name, table }, column, row: { key }, cell, onClose }: { root: string; place: Place; column: string; row: TableRow; cell: string | null; onClose: () => void }) {
  const isCut = cell !== null && cell.length > CELL_CHARS
  const [long, setLong] = useState<string | null>(null)
  useEffect(() => {
    setLong(null)
    if (!isCut) return
    let current = true
    void attempt(() => api.databases.cell(root, name, { table, column, key })).then((value) => current && setLong(value ?? null))
    return () => void (current = false)
  }, [root, name, table, column, key, cell, isCut])
  const value = isCut ? long : cell
  const text = useMemo(() => inLines(value ?? ''), [value])
  const date = dateOf(value)
  return (
    <section className={styles.value} aria-label={column}>
      <header>
        <code className="cut">{column}</code>
        {date && <small>{date}</small>}
        <span className="grow" />
        <IconButton icon="copy" tip={t('common.copy')} disabled={value === null} onClick={() => void navigator.clipboard.writeText(text).then(() => toast({ title: t('chat.copied'), tone: 'ok' }))} />
        <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
      </header>
      {value === null ? isCut ? <Busy>{t('databases.reading')}</Busy> : <pre className="dim">NULL</pre> : <pre tabIndex={0}>{text.slice(0, SHOWN_CHARS)}</pre>}
      {text.length > SHOWN_CHARS && <footer>{t('databases.cut', { n: whole(SHOWN_CHARS) })}</footer>}
    </section>
  )
}

function inLines(value: string): string {
  if (!/^\s*[[{]/.test(value)) return value
  try {
    return JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    return value
  }
}

/** Cosmo notes times in milliseconds since 1970. So large a number is one: from 2001 to 2096. */
const dateOf = (value: string | null): string | null =>
  value !== null && /^[1-3]\d{12}$/.test(value) ? new Intl.DateTimeFormat(currentLocale(), { dateStyle: 'medium', timeStyle: 'medium' }).format(Number(value)) : null
