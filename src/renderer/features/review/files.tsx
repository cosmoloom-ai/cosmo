import { type KeyboardEvent, memo, type MouseEvent, useMemo, useState } from 'react'
import type { Author, ChangeRow } from '../../../shared/review'
import { IconButton } from '../../kit/button'
import { Icon, type IconName } from '../../kit/icon'
import { VirtualList } from '../../kit/list'
import { AgentGlyph } from '../../kit/status'
import { Cut } from '../../kit/text'
import { t, useLocale } from '../../lib/i18n'
import { LineCounts } from './counts'
import styles from './review.module.css'

export interface FileActions {
  pick: (row: ChangeRow) => void
  /** Into the commit, or out of it again. */
  stage: (rows: readonly ChangeRow[], on: boolean) => void
  discard: (rows: readonly ChangeRow[]) => void
  setViewed: (row: ChangeRow, viewed: boolean) => void
  menu: (event: MouseEvent, row: ChangeRow) => void
  open: (row: ChangeRow) => void
}

interface FilesProps {
  groups: readonly Group[]
  /** The files stand under their folders. */
  folders: boolean
  authors: readonly Author[]
  current: ChangeRow | null
  /** Open notes by file. */
  notes: ReadonlyMap<string, number>
  does: FileActions
  /** Moves the keyboard to the diff. */
  enter: () => void
}

/** Files that belong together: a part, or what other sessions changed in a folder they share. */
export type Group = readonly [id: 'conflict' | 'staged' | 'changed' | 'others' | 'committed', rows: readonly ChangeRow[]]
type Line = { kind: 'section'; id: Group[0]; rows: readonly ChangeRow[]; closed: boolean } | { kind: 'folder'; id: Group[0]; name: string } | { kind: 'file'; row: ChangeRow }

const ROW = 31
const SECTION = 28
const HEIGHTS: Record<Line['kind'], number> = { section: SECTION, folder: 24, file: ROW }

export const keyOf = ({ part, path }: ChangeRow): string => `${part} ${path}`
const folderOf = ({ path }: ChangeRow): string => path.slice(0, path.lastIndexOf('/') + 1)
const lineKey = (line: Line): string => (line.kind === 'file' ? keyOf(line.row) : line.kind === 'folder' ? `${line.id} ${line.name}` : line.id)

/** The files in the order they are shown, in their groups. `run`: the session whose files come first where several share the folder. `folders`: those of a folder stand together. */
export function groupsOf(rows: readonly ChangeRow[], authors: readonly Author[], run: string | null, folders: boolean): Group[] {
  const isOthers = ({ part, by }: ChangeRow): boolean => run !== null && authors.length > 1 && (part === 'staged' || part === 'changed') && !by.includes(run)
  const sorted = folders ? [...rows].sort((a, b) => folderOf(a).localeCompare(folderOf(b))) : rows
  const groups = Map.groupBy(sorted, (row) => (isOthers(row) ? 'others' : row.part))
  return (['conflict', 'staged', 'changed', 'others', 'committed'] as const).flatMap((id) => (groups.has(id) ? [[id, groups.get(id)!] as const] : []))
}

/** The changed files. Up and down picks one, Space marks it as looked at, S stages it, Backspace throws it away, Enter goes to its lines. */
export function Files({ groups, folders, authors, current, notes, does, enter }: FilesProps) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set(['others']))
  const lines = useMemo(() => groups.flatMap(([id, rows]): Line[] => {
    const files = rows.flatMap((row, i): Line[] => {
      const name = folderOf(row)
      const isFirst = folders && name !== '' && (i === 0 || folderOf(rows[i - 1]!) !== name)
      return [...(isFirst ? [{ kind: 'folder' as const, id, name }] : []), { kind: 'file', row }]
    })
    return groups.length > 1 ? [{ kind: 'section', id, rows, closed: closed.has(id) }, ...(closed.has(id) ? [] : files)] : files
  }), [groups, closed, folders])
  const picked = current && keyOf(current)
  const at = lines.findIndex((line) => line.kind === 'file' && keyOf(line.row) === picked)
  const toggle = (id: string): void => setClosed((now) => new Set(now.has(id) ? [...now].filter((other) => other !== id) : [...now, id]))

  const move = (by: 1 | -1): void => {
    for (let i = at + by; i >= 0 && i < lines.length; i += by) {
      const line = lines[i]!
      if (line.kind === 'file') return does.pick(line.row)
    }
  }
  const press = (event: KeyboardEvent): void => {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(1), ArrowUp: () => move(-1), Enter: enter,
      ...(current && { ' ': () => does.setViewed(current, !current.viewed) }),
      ...(current && canStage(current) && { s: () => does.stage([current], current.part !== 'staged') }),
      ...(current && canDiscard(current) && { Backspace: () => does.discard([current]) })
    }
    if (!keys[event.key]) return
    event.preventDefault()
    keys[event.key]!()
  }
  const height = lines.reduce((sum, { kind }) => sum + HEIGHTS[kind], 8)
  return (
    <div className={styles.files} role="listbox" tabIndex={0} aria-label={t('changes.title')} onKeyDown={press} style={{ height }}>
      <VirtualList folds items={lines} active={at} keyOf={lineKey} rowHeight={({ kind }) => HEIGHTS[kind]}>
        {(line) => line.kind === 'section'
          ? <Section {...line} toggle={() => toggle(line.id)} does={does} />
          : line.kind === 'folder' ? <div className={styles.under}><Icon name="folder" size={12} /><Cut>{line.name.slice(0, -1)}</Cut></div>
          : <File row={line.row} short={folders} authors={authors} isCurrent={keyOf(line.row) === picked} notes={notes.get(line.row.path) ?? 0} does={does} />}
      </VirtualList>
    </div>
  )
}

function Section({ id, rows, closed, toggle, does }: { id: Group[0]; rows: readonly ChangeRow[]; closed: boolean; toggle: () => void; does: FileActions }) {
  return (
    <div className={styles.section} data-closed={closed || undefined}>
      <button type="button" className={styles.fold} aria-expanded={!closed} onClick={toggle}><Icon name="chevron-down" size={12} />{t(`review.part_${id}`)}<span>{rows.length}</span></button>
      {(id === 'staged' || id === 'changed') && <button type="button" className={styles.all} onClick={() => does.stage(rows, id === 'changed')}>{t(id === 'staged' ? 'sc.unstage_all' : 'sc.stage_all')}</button>}
    </div>
  )
}

export const canStage = ({ part }: ChangeRow): boolean => part === 'staged' || part === 'changed'
export const canDiscard = ({ part }: ChangeRow): boolean => part === 'changed'

export function iconOf({ code, part }: Pick<ChangeRow, 'code' | 'part'>): IconName {
  if (part === 'conflict') return 'circle-alert'
  if (code === '??' || code.includes('A')) return 'file-plus'
  return code.includes('D') ? 'file-x' : 'file'
}

/** A path with its folder in grey; `short`: without it. */
export function PathName({ path, gone, short }: { path: string; gone?: boolean; short?: boolean }) {
  const cut = path.lastIndexOf('/') + 1
  return (
    <span className={styles.name} data-tip={path} data-tip-when="cut">
      {cut > 0 && !short && <span className={styles.folder}>{path.slice(0, cut)}</span>}
      <span className={gone ? `${styles.base} ${styles.gone}` : styles.base}>{path.slice(cut)}</span>
    </span>
  )
}

const File = memo(function File({ row, short, authors, isCurrent, notes, does }: { row: ChangeRow; short: boolean; authors: readonly Author[]; isCurrent: boolean; notes: number; does: FileActions }) {
  useLocale()
  const writers = authors.filter(({ run }) => row.by.includes(run))
  const only = (run: () => void) => (event: MouseEvent) => {
    event.stopPropagation()
    run()
  }
  const isStaged = row.part === 'staged'
  return (
    <div
      role="option" aria-selected={isCurrent} aria-label={row.path} className={styles.file} data-short={short || undefined} data-kind={row.part} data-viewed={row.viewed || undefined}
      onClick={() => does.pick(row)} onDoubleClick={() => does.open(row)} onContextMenu={(event) => does.menu(event, row)}
    >
      <Icon name={row.viewed ? 'check' : iconOf(row)} size={14} />
      <PathName path={row.path} gone={iconOf(row) === 'file-x'} short={short} />
      {writers.length > 0 && <span className={styles.by} data-tip={writers.map(({ title }) => title).join('\n')}>{writers.map(({ run, agent }) => <AgentGlyph key={run} agent={agent} size={13} />)}</span>}
      {notes > 0 && <span className={styles.noted}><Icon name="message-square" size={11} />{notes}</span>}
      <LineCounts added={row.added} removed={row.removed} />
      <span className={styles.does}>
        {canDiscard(row) && <IconButton icon="undo-2" size={24} iconSize={13} tip={t('sc.discard')} onClick={only(() => does.discard([row]))} />}
        {canStage(row) && <IconButton icon={isStaged ? 'minus' : 'plus'} size={24} iconSize={13} tip={t(isStaged ? 'sc.unstage' : 'sc.stage')} onClick={only(() => does.stage([row], !isStaged))} />}
        <IconButton icon={row.viewed ? 'eye-off' : 'check'} size={24} iconSize={13} tip={t(row.viewed ? 'review.not_viewed' : 'review.viewed')} onClick={only(() => does.setViewed(row, !row.viewed))} />
      </span>
    </div>
  )
})
