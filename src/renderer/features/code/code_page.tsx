import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PageProps } from '../../app/pages'
import { PageHead } from '../../app/page_head'
import { Button, IconButton } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { useLeave } from '../../kit/leave'
import { Menu, MenuItem } from '../../kit/menu'
import { Grip } from '../../kit/split'
import { Empty } from '../../kit/text'
import { runCommand, useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import type { Page } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'
import { codeOf, loadCode, openFile, setCode, useCode } from './code_state'
import styles from './code_page.module.css'
import { folderOf } from './kinds'
import { SearchPanel } from './search/search_panel'
import { EXPLORER, findInFiles, setExplorerWidth, showExplorer, useExplorer } from './search/search_state'
import { Sides } from './sides'
import { Tabs } from './tabs'
import { FileTree, type Naming } from './tree/tree'

const HIDES_IGNORED = 'code hides ignored'
/** Pages that were followed already: coming back to Code shows it as it was left, not the file it was once opened with. */
const followed = new WeakSet<Page>()

/** The project's files: the tree or the search at the left, the open files beside it. */
export default function CodePage({ workspace: { root }, page }: PageProps<'code'>) {
  const ready = useCode(root, (code) => code.ready)
  const active = useCode(root, (code) => code.active)
  const { hidden } = useExplorer()
  const box = useRef<HTMLDivElement>(null)
  const quickKeys = useKeys('editor.quickOpen')

  useEffect(() => void loadCode(root), [root])
  useEffect(() => {
    if (!page.file || followed.has(page)) return
    followed.add(page)
    openFile(root, page.file, { line: page.line, focus: true })
  }, [root, page])
  // The keys of the page work before anything in it was clicked.
  useEffect(() => {
    if (document.activeElement === document.body) box.current?.focus()
  }, [])

  return (
    <div ref={box} tabIndex={-1} className={styles.page} data-context="tabs" data-testid="code-page">
      <Head root={root} hasTabs={active !== null} />
      <div className={styles.body}>
        {!hidden && <Explorer root={root} />}
        <div className={styles.file}>
          {active !== null ? <Sides root={root} /> : ready && (
            <Empty icon="file-code" title={t('code.pick')} hint={quickKeys ? t('code.pick_hint', { keys: quickKeys }) : undefined}>
              <Button onClick={() => runCommand('editor.quickOpen')}>{t('code.open_file')}</Button>
            </Empty>
          )}
        </div>
      </div>
    </div>
  )
}

/** The title bar: over the explorer its two sides, over the file the open tabs. */
function Head({ root, hasTabs }: { root: string; hasTabs: boolean }) {
  const { hidden, width } = useExplorer()
  const panel = useCode(root, (code) => code.panel)
  const noSidebar = usePrefs((prefs) => prefs.sidebar.hidden)
  return (
    <PageHead controls={hidden && <IconButton icon="search" tip={t('code.find_in_files')} onClick={() => findInFiles(root)} />}>
      <div className={styles.sides} data-hidden={hidden || undefined} data-lead={noSidebar || undefined} style={{ ['--explorer' as string]: `${width}px` }}>
        <IconButton icon="list-tree" tip={t(hidden ? 'code.show_explorer' : 'code.hide_explorer')} pressed={!hidden} onClick={() => showExplorer(hidden)} data-testid="explorer-toggle" />
        {!hidden && <Segments label={t('code.explorer')} value={panel} onChange={(next) => (next === 'search' ? findInFiles(root) : setCode(root, { panel: next }))} items={[{ value: 'files', label: t('code.files') }, { value: 'search', label: t('search.title') }]} />}
      </div>
      {hasTabs ? <Tabs root={root} /> : hidden && <h1>{t('place.code')}</h1>}
    </PageHead>
  )
}

function Explorer({ root }: { root: string }) {
  const { width } = useExplorer()
  const panel = useCode(root, (code) => code.panel)
  const box = useRef<HTMLDivElement>(null)
  const start = useRef(0)
  const page = (): HTMLElement => box.current!.closest<HTMLElement>('[data-context="tabs"]')!
  useLayoutEffect(() => void page().style.setProperty('--explorer', `${width}px`), [width])
  return (
    <>
      <div ref={useLeave(box)} className={styles.explorer}>{panel === 'files' ? <Files root={root} /> : <SearchPanel root={root} />}</div>
      <Grip
        orientation="vertical" label={t('code.explorer_width')} onStart={() => void (start.current = box.current!.clientWidth)}
        onDrag={(delta) => page().style.setProperty('--explorer', `${Math.min(EXPLORER.most, Math.max(EXPLORER.least, start.current + delta))}px`)}
        onEnd={() => setExplorerWidth(box.current!.clientWidth)} onDoubleClick={() => setExplorerWidth(EXPLORER.normal)}
      />
    </>
  )
}

function Files({ root }: { root: string }) {
  const [naming, setNaming] = useState<Naming | null>(null)
  const [hidesIgnored, setHides] = useState(() => localStorage.getItem(HIDES_IGNORED) !== null)
  const create = (kind: 'file' | 'folder') => () => {
    const { picked, open } = codeOf(root)
    // Into the picked folder when it is open, beside anything else.
    setNaming({ kind, folder: picked && open.has(picked) ? picked : picked ? folderOf(picked) : '' })
  }
  const toggleIgnored = (): void => {
    if (hidesIgnored) localStorage.removeItem(HIDES_IGNORED)
    else localStorage.setItem(HIDES_IGNORED, '1')
    setHides(!hidesIgnored)
  }
  return (
    <>
      <div className={styles.tools}>
        <IconButton icon="file-plus" size={24} iconSize={14} tip={t('code.new_file')} onClick={create('file')} data-testid="new-file" />
        <IconButton icon="folder-plus" size={24} iconSize={14} tip={t('code.new_folder')} onClick={create('folder')} data-testid="new-folder" />
        <span className="grow" />
        <Menu align="end" trigger={<IconButton icon="ellipsis" size={24} iconSize={14} tip={t('code.more')} data-testid="tree-more" />}>
          <MenuItem icon="chevrons-down-up" onClick={() => setCode(root, { open: new Set() })}>{t('code.collapse_all')}</MenuItem>
          <MenuItem icon="eye-off" checked={!hidesIgnored} onClick={toggleIgnored}>{t('code.show_ignored')}</MenuItem>
        </Menu>
      </div>
      <FileTree root={root} naming={naming} onNaming={setNaming} hidesIgnored={hidesIgnored} />
    </>
  )
}

