import { type DragEvent, useEffect, useState } from 'react'
import { IconButton } from '../../kit/button'
import { bringIntoView, useGlide } from '../../kit/glide'
import { FileIcon } from '../../kit/file_icons/file_icon'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, useContextMenu } from '../../kit/menu'
import { useCommand, useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { closeTabs, keepTab, moveTab, openBeside, showTab, stepTab, type Tab, useCode } from './code_state'
import { openDoc, useDocInfo } from './doc'
import { PopOutItem } from '../pop_outs/elsewhere'
import { PlaceItems } from './file_menu'
import { folderOf, nameOf } from './kinds'
import styles from './tabs.module.css'

const DRAGGED = 'application/x-cosmo-tab'

/** Names that several tabs share are shown with their folder. */
const folderShown = (tabs: readonly Tab[], tab: Tab): string => (tabs.some((other) => other !== tab && nameOf(other.path) === nameOf(tab.path)) ? nameOf(folderOf(tab.path)) || '/' : '')

/** The open files. */
export function Tabs({ root }: { root: string }) {
  const tabs = useCode(root, (code) => code.tabs)
  const active = useCode(root, (code) => code.active)
  const other = useCode(root, (code) => code.other)
  const [before, setBefore] = useState<number | null | undefined>(undefined)
  const [isOver, setIsOver] = useState(false)
  const box = useGlide<HTMLDivElement>(root)
  const closeKeys = useKeys('tabGroup.close')

  useCommand('tabGroup.close', () => active !== null && closeTabs(root, [active]))
  useCommand('tab.closeAll', () => closeTabs(root, tabs.map(({ id }) => id)))
  for (const [id, step] of STEPS) useCommand(id, () => stepTab(root, step), tabs.length > 1)

  // The active tab is in view, also when it was opened from the tree, and when the button for all tabs came beside it.
  useEffect(() => bringIntoView(box.current), [box, active, tabs.length, isOver])
  useEffect(() => {
    const row = box.current!
    const look = (): void => setIsOver(row.scrollWidth > row.clientWidth + 1)
    look()
    const observer = new ResizeObserver(look)
    observer.observe(row)
    return () => observer.disconnect()
  }, [tabs])

  const [menu, openMenu] = useContextMenu<Tab>((tab) => {
    const at = tabs.findIndex(({ id }) => id === tab.id)
    return (
      <>
        <MenuItem icon="x" trail={tab.id === active && closeKeys} onClick={() => closeTabs(root, [tab.id])}>{t('common.close')}</MenuItem>
        <MenuItem disabled={tabs.length < 2} onClick={() => closeTabs(root, tabs.filter(({ id }) => id !== tab.id).map(({ id }) => id))}>{t('code.close_others')}</MenuItem>
        <MenuItem disabled={at === tabs.length - 1} onClick={() => closeTabs(root, tabs.slice(at + 1).map(({ id }) => id))}>{t('code.close_right')}</MenuItem>
        <MenuItem onClick={() => closeTabs(root, tabs.map(({ id }) => id))}>{t('code.close_all')}</MenuItem>
        {!tab.kept && <MenuItem icon="pin" onClick={() => keepTab(root, tab.path)}>{t('code.keep_open')}</MenuItem>}
        <MenuLine />
        <MenuItem icon="square-split-horizontal" onClick={() => openBeside(root, tab.path, { focus: true })}>{t('code.open_beside')}</MenuItem>
        <PopOutItem root={root} page={{ place: 'code', file: tab.path }} />
        <PlaceItems root={root} path={tab.path} />
      </>
    )
  })
  const over = (event: DragEvent, id: number | null): void => {
    if (!event.dataTransfer.types.includes(DRAGGED)) return
    event.preventDefault()
    event.stopPropagation()
    setBefore(id)
  }
  const drop = (event: DragEvent): void => {
    const id = Number(event.dataTransfer.getData(DRAGGED))
    if (id && before !== undefined) moveTab(root, id, before)
    setBefore(undefined)
  }
  return (
    <>
      <div ref={box} role="tablist" className={styles.tabs} data-testid="code-tabs" onDragOver={(event) => over(event, null)} onDrop={drop} onDragLeave={() => setBefore(undefined)}
        onWheel={(event) => { if (!event.deltaX) box.current!.scrollLeft += event.deltaY }}>
        {tabs.map((tab, i) => (
          <div
            key={tab.id} data-glide={tab.id} role="tab" tabIndex={tab.id === active ? 0 : -1} aria-selected={tab.id === active} className={styles.tab} data-loose={!tab.kept || undefined} data-beside={(tab.id === other && other !== active) || undefined} data-before={before === tab.id || undefined} data-tip={tab.path} data-testid="code-tab" draggable
            onMouseDown={(event) => event.button === 1 && event.preventDefault()} onClick={() => showTab(root, tab.id)} onDoubleClick={() => keepTab(root, tab.path)} onAuxClick={(event) => event.button === 1 && closeTabs(root, [tab.id])}
            onContextMenu={(event) => openMenu(event, tab)} onKeyDown={(event) => { if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') stepTab(root, event.key === 'ArrowRight' ? 1 : -1) }}
            onDragStart={(event) => { event.dataTransfer.setData(DRAGGED, String(tab.id)); event.dataTransfer.effectAllowed = 'move' }} onDragOver={(event) => over(event, isPast(event) ? (tabs[i + 1]?.id ?? null) : tab.id)} onDragEnd={() => setBefore(undefined)}
          >
            <FileIcon path={tab.path} size={14} />
            <span className="cut">{nameOf(tab.path)}{folderShown(tabs, tab) && <small>{folderShown(tabs, tab)}</small>}</span>
            <button type="button" tabIndex={-1} className={styles.close} aria-label={t('common.close')} onClick={(event) => { event.stopPropagation(); closeTabs(root, [tab.id]) }}><Unsaved root={root} path={tab.path} /><Icon name="x" size={12} /></button>
          </div>
        ))}
        {before === null && <i className={styles.end} />}
      </div>
      {isOver && (
        <Menu align="end" trigger={<IconButton icon="chevron-down" size={24} iconSize={13} tip={t('code.all_tabs')} />}>
          {tabs.map((tab) => <MenuItem key={tab.id} lead={<FileIcon path={tab.path} />} checked={tab.id === active} hint={folderOf(tab.path) || undefined} onClick={() => showTab(root, tab.id)}>{nameOf(tab.path)}</MenuItem>)}
        </Menu>
      )}
      {menu}
    </>
  )
}

/** Whether the pointer is over the second half of a tab: what is let go there comes after it. */
function isPast({ currentTarget, clientX }: DragEvent): boolean {
  const { left, width } = currentTarget.getBoundingClientRect()
  return clientX > left + width / 2
}

const STEPS = [['tab.nextAllTypes', 1], ['tab.previousAllTypes', -1], ['tab.nextSameType', 1], ['tab.previousSameType', -1]] as const

/** A dot in place of the cross while the file is not saved. */
function Unsaved({ root, path }: { root: string; path: string }) {
  const doc = openDoc(root, path)
  return doc ? <Dot doc={doc} /> : null
}
const Dot = ({ doc }: { doc: NonNullable<ReturnType<typeof openDoc>> }) => (useDocInfo(doc).unsaved ? <i className={styles.dot} /> : null)
