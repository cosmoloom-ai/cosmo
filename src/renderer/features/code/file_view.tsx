import { type ReactNode, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Button, IconButton } from '../../kit/button'
import { type Segment, Segments } from '../../kit/choice'
import { Icon } from '../../kit/icon'
import { Leaving } from '../../kit/leave'
import { Menu, MenuItem, MenuLine, useContextMenu } from '../../kit/menu'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { useCommand, useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { later } from '../../lib/later'
import type { DiffLine, FileChanges } from '../../../shared/files'
import { DiffLines } from './diff_lines'
import { ConflictBar, DiskBanner } from './disk_banner'
import { type Doc, OnSide, useCursor, useDoc, useDocInfo } from './doc'
import { conflictsIn } from './editor/conflicts'
import { openFind } from './editor/find_panel'
import { type Place, TextEditor } from './editor/text_editor'
import { PopOutItem } from '../pop_outs/elsewhere'
import { copyRelativePath, EditorItems, PlaceItems } from './file_menu'
import styles from './file_view.module.css'
import { FormatterDialog } from './formatter_dialog'
import { type FileKind, folderOf, kindOf, nameOf } from './kinds'
import { type Mode, modeOf, setModeOf } from './modes'
import { findInFiles } from './search/search_state'
import { SendBox } from './send_box'
import { StatusLine } from './status_line'

// Each kind of file brings its view when the first of it is opened; the bar is there before.
const CodeField = later(async () => ({ default: (await import('./editor/code_field')).CodeField }))
const MarkdownView = later(async () => ({ default: (await import('./viewers/markdown_view')).MarkdownView }))
const MermaidView = later(async () => ({ default: (await import('./viewers/mermaid_view')).MermaidView }), ({ bar }) => bar())
const PictureView = later(async () => ({ default: (await import('./viewers/picture_view')).PictureView }), ({ bar }) => bar(null))
const TableView = later(async () => ({ default: (await import('./viewers/table_view')).TableView }), ({ bar }) => bar())
const NotebookView = later(async () => ({ default: (await import('./viewers/notebook_view')).NotebookView }), ({ bar }) => bar())
const PdfView = later(async () => ({ default: (await import('./viewers/pdf_view')).PdfView }), ({ bar }) => bar(null))

export interface FileViewProps {
  /** An open workspace, or a worktree of one. */
  root: string
  /** The file's path from there, with `/`. */
  file: string
  /** Shows this line (from 1), in the text. */
  line?: number | null
  column?: number
  /** Another value shows the line again. */
  again?: unknown
  /** Without the bar with the path and the views. */
  bare?: boolean
  /** Takes the keyboard when it opens. */
  focus?: boolean
  /** The user began to change it. */
  onEdit?: () => void
}

/** A file, whatever it is: its text to edit, or a view for its kind. It stands on its own, in a tab or beside something else. */
export function FileView(props: FileViewProps) {
  const kind = kindOf(props.file)
  return (
    <div className={styles.view} data-context="editor" data-testid="file-view">
      {kind === 'picture' || kind === 'pdf' ? <Media key={props.file} {...props} kind={kind} /> : <TextFile {...props} kind={kind} />}
    </div>
  )
}

/** A picture or a PDF: it is only looked at. */
function Media({ root, file, bare, kind }: FileViewProps & { kind: 'picture' | 'pdf' }) {
  useCommand('editor.copyRelativePath', () => void attempt(() => copyRelativePath(file)))
  const bar = (tools: ReactNode): ReactNode => !bare && (
    <Bar path={file} menu={<><MenuItem icon="external-link" onClick={() => void attempt(() => api.files.openOutside(root, file))}>{t(kind === 'pdf' ? 'pdf.open_viewer' : 'code.open_outside')}</MenuItem><MenuLine /><PopOutItem root={root} page={{ place: 'code', file }} /><PlaceItems root={root} path={file} /></>}>{tools}</Bar>
  )
  return kind === 'pdf' ? <PdfView root={root} path={file} bar={bar} /> : <PictureView root={root} path={file} bar={bar} />
}

function TextFile({ root, file, line, column, again, bare, focus = false, onEdit, kind }: FileViewProps & { kind: FileKind }) {
  const doc = useDoc(root, file)
  const info = useDocInfo(doc)
  const settings = useLive(live.editorSettings.all, 'all')
  const changes = useLive(live.files.changes, info.opened?.kind === 'text' ? { root, path: info.path } : null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const place = useMemo<Place | null>(() => (line ? { line, column } : null), [line, column, again])
  const [formats, setFormats] = useState(false)
  const [comparison, setComparison] = useState<readonly DiffLine[] | null>(null)
  const { opened, path } = info
  const rich = kind !== 'text'
  const [mode, setModeNow] = useMode(root, path, place)

  useEffect(() => {
    if (info.unsaved) onEdit?.()
    // Once, when it begins.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info.unsaved])
  const toggle = (): false | void => (rich ? setModeNow(mode === 'view' ? 'source' : 'view') : false)
  useCommand('editor.save', () => void attempt(doc.save), opened?.kind === 'text')
  useCommand('editor.toggleWordWrap', () => settings && void attempt(() => api.editorSettings.set({ word_wrap: !settings.word_wrap })))
  useCommand('editor.copyRelativePath', () => void attempt(() => copyRelativePath(path)))
  useCommand('editor.toggleMarkdownPreview', toggle)
  const compare = async (on: boolean): Promise<void> => setComparison(on ? ((await attempt(doc.compare)) ?? null) : null)

  if (info.error) return <Empty icon="file-x" title={t('code.not_opened')} hint={info.error.message} />
  if (!opened || !settings) return null
  if (opened.kind !== 'text') return <Unreadable root={root} path={path} opened={opened} bare={bare} />

  const views: Segment<Mode>[] = [...(rich ? [{ value: 'view' as const, label: t(VIEW_NAMES[kind]!) }] : []), { value: 'source', label: t(rich ? 'code.source' : 'code.file') }, ...(changes && hasChanges(changes) ? [{ value: 'diff' as const, label: t('code.diff') }] : [])]
  const shown = mode === 'diff' && views.at(-1)!.value !== 'diff' ? (rich ? 'view' : 'source') : mode
  const bar = (tools?: ReactNode): ReactNode => !bare && (
    <Bar path={path} unsaved={info.unsaved} changes={changes} menu={<><EditorItems settings={settings} onFormatter={() => setFormats(true)} /><PopOutItem root={root} page={{ place: 'code', file: path }} /><PlaceItems root={root} path={path} /></>}>
      {tools}
      {views.length > 1 && <Segments label={t('code.view')} value={shown} items={views} onChange={setModeNow} />}
    </Bar>
  )
  const rest = <DiskBanner doc={doc} comparing={comparison !== null} onCompare={(on) => void compare(on)} />
  const dialog = formats && <FormatterDialog root={root} onClose={() => setFormats(false)} />
  if (comparison) return <>{bar()}{rest}<DiffLines path={path} lines={comparison} />{dialog}</>
  if (shown === 'diff') return <>{bar()}{rest}<Diff root={root} path={path} changes={changes!} />{dialog}</>
  if (shown === 'view') {
    return (
      <>
        {kind === 'markdown' && <>{bar()}{rest}<MarkdownView doc={doc} /></>}
        {kind === 'mermaid' && <MermaidView doc={doc} bar={bar} banner={rest} />}
        {kind === 'svg' && <PictureView root={root} path={path} bar={bar} />}
        {kind === 'table' && <TableView doc={doc} bar={bar} banner={rest} />}
        {kind === 'notebook' && <NotebookView doc={doc} bar={bar} banner={rest} />}
        {dialog}
      </>
    )
  }
  return <>{bar()}{rest}<Source doc={doc} settings={settings} place={place} focus={focus} />{dialog}</>
}

const VIEW_NAMES: Partial<Record<FileKind, string>> = { markdown: 'code.preview', mermaid: 'code.preview', svg: 'code.picture', table: 'code.table', notebook: 'code.notebook' }
const hasChanges = ({ hunks }: FileChanges): boolean => hunks.length > 0

/** The view a file was left in; a line to show is in its text. */
function useMode(root: string, path: string, place: Place | null): [Mode, (mode: Mode) => void] {
  const { side } = useContext(OnSide)
  const [, again] = useState(0)
  const [seen, setSeen] = useState<Place | null>(null)
  if (place !== seen) {
    setSeen(place)
    if (place) setModeOf(root, path, side, 'source')
  }
  const set = useCallback((mode: Mode) => {
    setModeOf(root, path, side, mode)
    again((n) => n + 1)
  }, [root, path, side])
  return [modeOf(root, path, side), set]
}

interface BarProps {
  path: string
  unsaved?: boolean
  changes?: FileChanges
  menu: ReactNode
  children?: ReactNode
}

/** Over a file: where it is, how much of it is not committed, its views and the rest in a menu. */
export function Bar({ path, unsaved, changes, menu, children }: BarProps) {
  const folder = folderOf(path)
  const { used, onClose } = useContext(OnSide)
  return (
    <header className={styles.bar} data-idle={!used || undefined}>
      <div className={styles.path} data-tip={path} data-tip-when="cut" data-testid="file-path">
        {folder && <span className={styles.folder}><bdi>{folder}/</bdi></span>}<span className={styles.name}>{nameOf(path)}</span>
      </div>
      {unsaved && <i className={styles.unsaved} data-tip={t('code.unsaved')} data-testid="unsaved" />}
      {changes && (changes.added > 0 || changes.removed > 0) && <span className={styles.counts} data-tip={t('code.since_commit')}>{changes.added > 0 && <b data-tone="add">+{changes.added}</b>}{changes.removed > 0 && <b data-tone="del">-{changes.removed}</b>}</span>}
      <span className="grow" />
      {children}
      <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('code.more')} data-testid="file-more" />}>{menu}</Menu>
      {onClose && <IconButton icon="x" tip={t('code.close_side')} onClick={onClose} data-testid="close-side" />}
    </header>
  )
}

function Diff({ root, path, changes }: { root: string; path: string; changes: FileChanges }) {
  const [lines, setLines] = useState<readonly DiffLine[] | null>(null)
  useEffect(() => {
    let isCurrent = true
    void attempt(() => api.files.diff(root, path)).then((next) => isCurrent && setLines(next ?? []))
    return () => {
      isCurrent = false
    }
  }, [root, path, changes])
  return lines && <DiffLines path={path} lines={lines} />
}

/** The number of merge conflicts in the text. */
const useConflictCount = (doc: Doc): number => useSyncExternalStore(doc.onText, () => (doc.state ? conflictsIn(doc.state).length : 0))

function Source({ doc, settings, place, focus }: { doc: Doc; settings: React.ComponentProps<typeof TextEditor>['settings']; place: Place | null; focus: boolean }) {
  const [sends, setSends] = useState(false)
  const { selected } = useCursor(doc)
  const count = useConflictCount(doc)
  const { path } = useDocInfo(doc)
  const sendKeys = useKeys('editor.sendLines')
  const readOnly = doc.state?.readOnly ?? false
  const clipboard = (command: 'cut' | 'copy') => () => {
    doc.view?.focus()
    document.execCommand(command)
  }
  const paste = async (): Promise<void> => {
    const text = await navigator.clipboard.readText()
    if (doc.view) doc.dispatch({ ...doc.view.state.replaceSelection(text), userEvent: 'input.paste' })
    doc.view?.focus()
  }
  const selection = (): string => doc.state!.sliceDoc(doc.state!.selection.main.from, doc.state!.selection.main.to)
  const [menu, openMenu] = useContextMenu(() => (
    <>
      <MenuItem icon="message-square-plus" trail={sendKeys} onClick={() => setSends(true)}>{t('code.send_selection')}</MenuItem>
      <MenuItem icon="folder-search" disabled={!selected || selection().includes('\n')} onClick={() => findInFiles(doc.root, { query: selection() })}>{t('code.find_in_files')}</MenuItem>
      <MenuLine />
      {!readOnly && <MenuItem icon="scissors" disabled={!selected} onClick={clipboard('cut')}>{t('code.cut')}</MenuItem>}
      <MenuItem icon="copy" disabled={!selected} onClick={clipboard('copy')}>{t('code.copy')}</MenuItem>
      {!readOnly && <MenuItem icon="clipboard-paste" onClick={() => void attempt(paste)}>{t('code.paste')}</MenuItem>}
      <MenuItem icon="scan-text" onClick={() => doc.state && doc.dispatch({ selection: { anchor: 0, head: doc.state.doc.length } })}>{t('code.select_all')}</MenuItem>
      <MenuLine />
      <PlaceItems root={doc.root} path={path} />
    </>
  ))
  useCommand('editor.sendLines', () => setSends(true))
  useCommand('view.find', () => doc.view && openFind(doc.view))
  return (
    <>
      {count > 0 && <ConflictBar doc={doc} count={count} />}
      <TextEditor doc={doc} settings={settings} place={place} focus={focus} onContextMenu={(event) => openMenu(event)}>
        {sends && <SendBox doc={doc} onClose={() => setSends(false)} />}
      </TextEditor>
      <StatusLine doc={doc} settings={settings}>
        {selected > 0 && !sends && <button type="button" className={styles.send} data-testid="send-selection" onClick={() => setSends(true)}><Icon name="message-square-plus" size={12} />{t('code.send_selection')}{sendKeys && <kbd>{sendKeys}</kbd>}</button>}
      </StatusLine>
      {menu}
    </>
  )
}

/** A file that is no text to edit: it is gone, a folder, binary or too large. */
function Unreadable({ root, path, opened, bare }: { root: string; path: string; opened: Exclude<NonNullable<ReturnType<typeof useDocInfo>['opened']>, { kind: 'text' }>; bare?: boolean }) {
  const outside = <Button onClick={() => void attempt(() => api.files.reveal(root, path))}>{t('code.show_in_folder')}</Button>
  return (
    <>
      {!bare && <Bar path={path} menu={<PlaceItems root={root} path={path} />} />}
      {opened.kind === 'missing' && <Empty icon="file-x" title={t('code.missing')} hint={t('code.missing_hint')} />}
      {opened.kind === 'folder' && <Empty icon="folder" title={t('code.is_folder')} />}
      {opened.kind === 'binary' && <Empty icon="file-box" title={t('code.binary')} hint={sizeOf(opened.size)}>{outside}</Empty>}
      {opened.kind === 'large' && (
        <>
          <Leaving className={styles.banner} role="status"><Icon name="info" /><p>{t('code.too_large', { size: sizeOf(opened.size) })}</p>{outside}</Leaving>
          <CodeField value={opened.head} lineNumbers className={styles.head} />
        </>
      )}
    </>
  )
}

const sizeOf = (bytes: number): string => (bytes < 1 << 20 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1 << 20)).toFixed(1)} MB`)
