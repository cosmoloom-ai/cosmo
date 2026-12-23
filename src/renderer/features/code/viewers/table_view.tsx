import { redo, undo } from '@codemirror/commands'
import { type ReactNode, useMemo, useRef, useState } from 'react'
import { columnsOf, type Delimiter, deleteColumn, deleteRow, delimiterOf, insertColumn, insertRow, parse, serialize, setCell, sorted, swapColumns, type Table } from '../../../../core/csv'
import { Button } from '../../../kit/button'
import { Icon } from '../../../kit/icon'
import { Menu, MenuItem, MenuLine, useContextMenu } from '../../../kit/menu'
import { Empty } from '../../../kit/text'
import { t } from '../../../lib/i18n'
import { type Doc, useDocInfo, useDocText } from '../doc'
import styles from './table.module.css'
import { type CellAt, TableGrid } from './table_grid'

/** Files from this size on are only looked at, and only their first rows. */
const LARGE = 1 << 20
const MOST_ROWS = 5000

const DELIMITERS: readonly { value: Delimiter; label: string }[] = [{ value: ',', label: 'csv.comma' }, { value: ';', label: 'csv.semicolon' }, { value: '\t', label: 'csv.tab' }]
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** A CSV or TSV file as a table that can be edited. */
export function TableView({ doc, bar, banner }: { doc: Doc; bar: (tools?: ReactNode) => ReactNode; banner: ReactNode }) {
  const text = useDocText(doc)
  const { path, opened } = useDocInfo(doc)
  const [chosen, setChosen] = useState<Delimiter | null>(null)
  const delimiter = useMemo(() => chosen ?? delimiterOf(text, path), [chosen, text, path])
  const isLarge = text.length >= LARGE
  const readOnly = isLarge || (opened?.kind === 'text' && opened.readOnly)
  /** The table that was just made by an edit here: its text needs no reading. */
  const own = useRef<{ text: string; table: Table } | null>(null)
  const table = useMemo(() => (own.current?.text === text && own.current.table.delimiter === delimiter ? own.current.table : parse(text, delimiter, isLarge ? MOST_ROWS + 1 : undefined)), [text, delimiter, isLarge])
  const [at, setAt] = useState<CellAt>({ row: 0, column: 0 })
  const [sort, setSort] = useState<{ column: number; direction: 'up' | 'down' } | null>(null)
  const order = useMemo(() => (sort ? sorted(table, sort.column, sort.direction, names.compare) : null), [table, sort])
  const columns = columnsOf(table)

  const change = (next: Table): void => {
    own.current = { text: serialize(next), table: next }
    doc.replace(own.current.text, 'input.table')
  }
  const clamp = (cell: CellAt, rows = table.rows.length, wide = columns): void => setAt({ row: Math.max(0, Math.min(rows - 1, cell.row)), column: Math.max(0, Math.min(wide - 1, cell.column)) })
  const step = (back: boolean): void => {
    if (doc.state) (back ? undo : redo)({ state: doc.state, dispatch: (transaction) => doc.apply(transaction) })
  }
  const rowItems = (cell: CellAt): ReactNode => (
    <>
      <MenuItem icon="arrow-up" disabled={cell.row === 0} onClick={() => change(insertRow(table, cell.row))}>{t('csv.insert_row_above')}</MenuItem>
      <MenuItem icon="arrow-down" onClick={() => { change(insertRow(table, cell.row + 1)); setAt({ ...cell, row: cell.row + 1 }) }}>{t('csv.insert_row_below')}</MenuItem>
      <MenuItem icon="trash" danger disabled={cell.row === 0} onClick={() => { change(deleteRow(table, cell.row)); clamp(cell, table.rows.length - 1) }}>{t('csv.delete_row')}</MenuItem>
    </>
  )
  const columnItems = (cell: CellAt): ReactNode => {
    const insert = (to: number) => () => {
      change(insertColumn(table, to, t('csv.new_column', { n: to + 1 })))
      setAt({ row: 0, column: to })
      setSort(null)
    }
    const move = (to: number) => () => {
      change(swapColumns(table, cell.column, to))
      setAt({ ...cell, column: to })
      setSort(null)
    }
    return (
      <>
        <MenuItem icon="plus" onClick={insert(cell.column)}>{t('csv.insert_column_before')}</MenuItem>
        <MenuItem icon="plus" onClick={insert(cell.column + 1)}>{t('csv.insert_column_after')}</MenuItem>
        <MenuItem icon="arrow-left" disabled={cell.column === 0} onClick={move(cell.column - 1)}>{t('csv.move_column_left')}</MenuItem>
        <MenuItem icon="arrow-right" disabled={cell.column >= columns - 1} onClick={move(cell.column + 1)}>{t('csv.move_column_right')}</MenuItem>
        <MenuItem icon="trash" danger disabled={columns < 2} onClick={() => { change(deleteColumn(table, cell.column)); clamp(cell, undefined, columns - 1); setSort(null) }}>{t('csv.delete_column')}</MenuItem>
      </>
    )
  }
  const sortItems = (column: number): ReactNode => (
    <>
      <MenuItem icon="arrow-up" checked={sort?.column === column && sort.direction === 'up'} onClick={() => setSort({ column, direction: 'up' })}>{t('csv.sort_ascending')}</MenuItem>
      <MenuItem icon="arrow-down" checked={sort?.column === column && sort.direction === 'down'} onClick={() => setSort({ column, direction: 'down' })}>{t('csv.sort_descending')}</MenuItem>
      <MenuItem icon="list-ordered" checked={sort === null} onClick={() => setSort(null)}>{t('csv.original_order')}</MenuItem>
    </>
  )
  const [menu, openMenu] = useContextMenu<CellAt>((cell) => <>{sortItems(cell.column)}{!readOnly && <><MenuLine />{rowItems(cell)}<MenuLine />{columnItems(cell)}</>}</>)

  const tool = (label: string, items: ReactNode): ReactNode => <Menu align="end" trigger={<Button small kind="ghost">{label}<span data-wide><Icon name="chevron-down" size={12} /></span></Button>}>{items}</Menu>
  const auto = delimiterOf(text, path)
  return (
    <>
      {bar(
        <>
          {tool(t('code.delimiter'), <>
            <MenuItem checked={chosen === null} hint={t(DELIMITERS.find(({ value }) => value === auto)!.label)} onClick={() => setChosen(null)}>{t('csv.auto')}</MenuItem>
            {DELIMITERS.map(({ value, label }) => <MenuItem key={value} checked={chosen === value} onClick={() => setChosen(value)}>{t(label)}</MenuItem>)}
          </>)}
          {!readOnly && table.rows.length > 0 && <>{tool(t('csv.rows'), rowItems(at))}{tool(t('csv.columns'), columnItems(at))}</>}
        </>
      )}
      {banner}
      {(isLarge || sort) && <p className={styles.note} role="status">{isLarge && t('code.csv_preview', { n: MOST_ROWS })}{isLarge && sort && ' · '}{sort && t('csv.inspection_only')}</p>}
      {table.rows.length ? (
        <TableGrid
          table={table} order={order} columns={columns} at={at} onAt={setAt} readOnly={readOnly} sort={sort} onUndo={step} onMenu={openMenu}
          onSort={(column) => setSort(sort?.column !== column ? { column, direction: 'up' } : sort.direction === 'up' ? { column, direction: 'down' } : null)}
          onEdit={(cell, value) => value !== (table.rows[cell.row]?.cells[cell.column] ?? '') && change(setCell(table, cell.row, cell.column, value))}
        />
      ) : <Empty icon="table" title={t('csv.empty')}>{!readOnly && <Button onClick={() => change(insertColumn(insertRow(table, 0), 0, t('csv.new_column', { n: 1 })))}>{t('csv.first_column')}</Button>}</Empty>}
      {menu}
    </>
  )
}
