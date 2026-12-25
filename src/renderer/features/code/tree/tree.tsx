import { type DragEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../../../kit/button'
import { Confirm } from '../../../kit/dialog'
import { FileIcon, FolderIcon } from '../../../kit/file_icons/file_icon'
import { Icon } from '../../../kit/icon'
import { VirtualList } from '../../../kit/list'
import { MenuItem, MenuLine, useContextMenu } from '../../../kit/menu'
import { Empty } from '../../../kit/text'
import { MAC } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { codeOf, openAbove, openBeside, openFile, setCode, toggleFolder, useCode } from '../code_state'
import { PlaceItems } from '../file_menu'
import { folderOf, isWithin, nameOf } from '../kinds'
import { findInFiles } from '../search/search_state'
import { createEntry, deleteEntry, duplicateEntry, importFiles, isTaken, moveEntry, renameEntry } from './file_actions'
import { NameField } from './name_field'
import styles from './tree.module.css'
import { type Row, useTree } from './tree_data'

const ROW = 28
/** A folder opens by itself when something is held over it this long. */
const SPRING_MS = 600
const MOVED = 'application/x-cosmo-path'

/** A name that is being written: for something new in `folder`, or for what is at `path`. */
export type Naming = { kind: 'file' | 'folder'; folder: string } | { kind: 'rename'; path: string; folder: string }
type Shown = Row | { naming: Naming; depth: number; path: string }

interface TreeProps {
  root: string
  naming: Naming | null
  onNaming: (naming: Naming | null) => void
  hidesIgnored: boolean
}

/** The files of a project. */
export function FileTree({ root, naming, onNaming, hidesIgnored }: TreeProps) {
  const open = useCode(root, (code) => code.open)
  const picked = useCode(root, (code) => code.picked)
  const active = useCode(root, (code) => code.tabs.find(({ id }) => id === code.active)?.path ?? null)
  const { rows, error, names } = useTree(root, open, hidesIgnored)
  const [dropAt, setDropAt] = useState<string | null>(null)
  const [forGood, setForGood] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const spring = useRef(0)

  const shown = useMemo<readonly Shown[]>(() => {
    if (!rows || !naming || naming.kind === 'rename') return rows ?? []
    const at = naming.folder ? rows.findIndex(({ path }) => path === naming.folder) : -1
    if (naming.folder && at < 0) return rows
    return rows.toSpliced(at + 1, 0, { naming, depth: at < 0 ? 0 : rows[at]!.depth + 1, path: '' } as unknown as Row)
  }, [rows, naming])
  const index = shown.findIndex((row) => (naming && naming.kind !== 'rename' ? 'naming' in row : row.path === picked))

  // The file on screen is shown in the tree, also when it was opened from somewhere else.
  useEffect(() => {
    if (active) openAbove(root, active)
  }, [root, active])

  const pick = (path: string): void => setCode(root, { picked: path })
  const use = (row: Row, keep = false): void => {
    pick(row.path)
    if (row.dir) toggleFolder(root, row.path)
    else openFile(root, row.path, { keep, focus: keep })
  }
  const remove = async (path: string): Promise<void> => {
    if (!(await deleteEntry(root, path))) setForGood(path)
  }
  /** Where something new goes: into the picked folder, or beside the picked file. */
  const folderOfRow = (row: Row | undefined): string => (!row ? '' : row.dir ? row.path : folderOf(row.path))

  const byKey = (event: KeyboardEvent): void => {
    if (!rows || (event.target as Element).tagName === 'INPUT') return
    const at = rows.findIndex(({ path }) => path === picked)
    const row = rows[at]
    const go = (to: number): void => {
      const next = rows[Math.min(rows.length - 1, Math.max(0, to))]
      if (next) pick(next.path)
    }
    const page = Math.floor((box.current?.clientHeight ?? 0) / ROW) - 1
    const isDelete = event.key === 'Delete' || (MAC && event.key === 'Backspace' && event.metaKey)
    if (event.key === 'ArrowDown') go(at + 1)
    else if (event.key === 'ArrowUp') go(at < 0 ? 0 : at - 1)
    else if (event.key === 'Home') go(0)
    else if (event.key === 'End') go(rows.length - 1)
    else if (event.key === 'PageDown') go(at + page)
    else if (event.key === 'PageUp') go(at - page)
    else if (event.key === 'ArrowRight' && row?.dir) row.open ? go(at + 1) : toggleFolder(root, row.path, true)
    else if (event.key === 'ArrowLeft' && row) row.open ? toggleFolder(root, row.path, false) : folderOf(row.path) && pick(folderOf(row.path))
    else if (event.key === 'Enter' && row) use(row, true)
    else if (event.key === ' ' && row && !typed.current.text) use(row)
    else if (event.key === 'F2' && row) onNaming({ kind: 'rename', path: row.path, folder: folderOf(row.path) })
    else if (isDelete && row) void remove(row.path)
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Letters go to the next name that starts with them.
      const now = performance.now()
      typed.current = { text: now - typed.current.at < 800 ? typed.current.text + event.key : event.key, at: now }
      const wanted = typed.current.text.toLocaleLowerCase()
      const from = wanted.length > 1 ? at : at + 1
      const next = [...rows.slice(Math.max(0, from)), ...rows.slice(0, Math.max(0, from))].find(({ name }) => name.toLocaleLowerCase().startsWith(wanted))
      if (next) pick(next.path)
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  const over = (event: DragEvent, row: Row | null): void => {
    const { types } = event.dataTransfer
    if (!types.includes('Files') && !types.includes(MOVED)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = types.includes(MOVED) ? 'move' : 'copy'
    const folder = folderOfRow(row ?? undefined)
    if (folder === dropAt) return
    setDropAt(folder)
    window.clearTimeout(spring.current)
    if (row?.dir && !row.open) spring.current = window.setTimeout(() => toggleFolder(root, row.path, true), SPRING_MS)
  }
  const endDrag = (): void => {
    window.clearTimeout(spring.current)
    setDropAt(null)
  }
  const drop = (event: DragEvent, row: Row | null): void => {
    event.preventDefault()
    event.stopPropagation()
    endDrag()
    const folder = folderOfRow(row ?? undefined)
    const from = event.dataTransfer.getData(MOVED)
    if (from) void moveEntry(root, from, folder)
    else void importFiles(root, [...event.dataTransfer.files], folder)
  }

  const [menu, openMenu] = useContextMenu<Row | null>((row) => {
    const folder = folderOfRow(row ?? undefined)
    const create = (kind: 'file' | 'folder') => () => {
      if (folder) toggleFolder(root, folder, true)
      onNaming({ kind, folder })
    }
    return (
      <>
        {row && !row.dir && (
          <>
            <MenuItem icon="file" onClick={() => openFile(root, row.path, { keep: true, focus: true })}>{t('code.open')}</MenuItem>
            <MenuItem icon="square-split-horizontal" onClick={() => openBeside(root, row.path, { focus: true })}>{t('code.open_beside')}</MenuItem>
          </>
        )}
        <MenuItem icon="file-plus" onClick={create('file')}>{t('code.new_file')}</MenuItem>
        <MenuItem icon="folder-plus" onClick={create('folder')}>{t('code.new_folder')}</MenuItem>
        {(!row || row.dir) && <MenuItem icon="folder-search" onClick={() => findInFiles(root, { scope: row?.path ?? '' })}>{t(row ? 'code.find_in_folder' : 'code.find_in_files')}</MenuItem>}
        {row && (
          <>
            <MenuLine />
            <MenuItem icon="pencil" trail="F2" onClick={() => onNaming({ kind: 'rename', path: row.path, folder: folderOf(row.path) })}>{t('code.rename')}</MenuItem>
            <MenuItem icon="files" onClick={() => void duplicateEntry(root, row)}>{t('code.duplicate')}</MenuItem>
            <MenuLine />
            <PlaceItems root={root} path={row.path} />
            <MenuLine />
            <MenuItem icon="trash" danger trail={MAC ? '⌘⌫' : 'Del'} onClick={() => void remove(row.path)}>{t('common.delete')}</MenuItem>
          </>
        )}
      </>
    )
  })

  if (error && !rows?.length) return <Empty icon="folder-x" title={t('code.folder_unreadable')} hint={error.message} />
  if (!rows) return null
  const name = (depth: number, now: Naming, isFolder = now.kind === 'folder'): React.ReactNode => (
    <NameField
      isFolder={isFolder}
      naming={now} depth={depth} isTaken={(text) => isTaken(names(now.folder), text, now.kind === 'rename' ? nameOf(now.path) : undefined)}
      onDone={(text) => {
        onNaming(null)
        box.current?.focus()
        if (text) void (now.kind === 'rename' ? renameEntry(root, now.path, text) : createEntry(root, now.folder, text, now.kind))
      }}
    />
  )
  return (
    <div
      ref={box} role="tree" aria-label={t('code.files')} tabIndex={0} className={styles.tree} data-testid="file-tree" data-drop={dropAt === '' || undefined} aria-activedescendant={picked ? `file ${picked}` : undefined}
      onKeyDown={byKey} onContextMenu={(event) => openMenu(event, null)} onDragOver={(event) => over(event, null)} onDrop={(event) => drop(event, null)}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && endDrag()}
      // Only for the keys: a press picks its own row, and the list must not go to its top under the pointer.
      onFocus={(event) => event.currentTarget.matches(':focus-visible') && !codeOf(root).picked && rows[0] && pick(rows[0].path)}
    >
      {shown.length === 0 && <Empty icon="folder-open" title={t('code.empty_folder')}><Button onClick={() => onNaming({ kind: 'file', folder: '' })}>{t('code.new_file')}</Button></Empty>}
      <VirtualList folds items={shown} keyOf={(row) => ('naming' in row ? 'naming' : row.path)} rowHeight={ROW} active={index} className={styles.list}>
        {(row) => 'naming' in row ? name(row.depth, row.naming) : naming?.kind === 'rename' && naming.path === row.path ? name(row.depth, naming, row.dir) : (
          <div
            id={`file ${row.path}`} role="treeitem" aria-level={row.depth + 1} aria-expanded={row.dir ? row.open : undefined} aria-selected={row.path === picked} className={styles.row} draggable
            data-active={row.path === active || undefined} data-ignored={row.ignored || undefined} data-letter={row.letter ?? undefined} data-drop={(dropAt && isWithin(row.path, dropAt)) || undefined}
            style={{ paddingLeft: 8 + row.depth * 14 }} data-testid="file-row" data-path={row.path}
            onMouseDown={(event) => event.button === 1 && event.preventDefault()} onAuxClick={(event) => event.button === 1 && !row.dir && openFile(root, row.path, { newTab: true })}
            onClick={() => use(row)} onDoubleClick={() => !row.dir && openFile(root, row.path, { keep: true, focus: true })} onContextMenu={(event) => { pick(row.path); openMenu(event, row) }}
            onDragStart={(event) => { event.dataTransfer.setData(MOVED, row.path); event.dataTransfer.setData('text/plain', row.path); event.dataTransfer.effectAllowed = 'copyMove' }}
            onDragOver={(event) => over(event, row)} onDrop={(event) => drop(event, row)} onDragEnd={endDrag}
          >
            {row.dir ? <><Icon name={row.open ? 'chevron-down' : 'chevron-right'} size={12} className={styles.fold} /><FolderIcon path={row.path} open={row.open} /></> : <><i className={styles.fold} /><FileIcon path={row.path} /></>}
            <span className="cut grow" data-tip={row.name} data-tip-when="cut">{row.name}</span>
            {row.link && <Icon name="link" size={11} />}
            {row.letter && (row.dir ? <i className={styles.dot} /> : <b className={styles.letter} data-tip={t(`code.git_${LETTERS[row.letter] ?? 'modified'}`)}>{row.letter}</b>)}
          </div>
        )}
      </VirtualList>
      {menu}
      {forGood && (
        <Confirm title={t('code.delete_title', { name: nameOf(forGood) })} text={t('code.delete_body')} action={t('code.delete_forever')} danger onClose={() => setForGood(null)} onConfirm={async () => {
          await api.files.removeForGood(root, forGood)
          setCode(root, { picked: folderOf(forGood) || null })
        }} />
      )}
    </div>
  )
}

/** The names of git's letters in the texts. */
const LETTERS: Record<string, string> = { U: 'untracked', A: 'added', M: 'modified', D: 'deleted', R: 'renamed', '!': 'conflict' }

