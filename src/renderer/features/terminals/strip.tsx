import { type PointerEvent, useEffect } from 'react'
import { Pane } from '../../../core/panes'
import type { TerminalTab } from '../../../shared/terminals'
import { IconButton } from '../../kit/button'
import { bringIntoView, useGlide } from '../../kit/glide'
import { Icon } from '../../kit/icon'
import { t } from '../../lib/i18n'
import type { Drag, Dragged } from './drag'
import { type Leaf, tabName } from './leaves'
import { NameField } from './name_field'
import styles from './page.module.css'
import { LeafIcon } from './pane'
import { lastIn, leadOf } from './place'

interface StripProps {
  tabs: readonly TerminalTab[]
  active: TerminalTab | null
  recent: readonly string[]
  leaf: (id: string) => Leaf
  renaming: TerminalTab | null
  drag: Drag | null
  onPick: (tab: TerminalTab) => void
  onClose: (tab: TerminalTab) => void
  onRename: (tab: TerminalTab, name: string | null) => void
  onAskName: (tab: TerminalTab) => void
  onMenu: (event: React.MouseEvent, tab: TerminalTab) => void
  onDrag: (event: PointerEvent<HTMLElement>, id: string, label: string, what: Dragged) => void
}

/** The tabs of the terminals, in the window's title bar. */
export function Strip({ tabs, active, recent, leaf, renaming, drag, onPick, onClose, onRename, onAskName, onMenu, onDrag }: StripProps) {
  const strip = useGlide<HTMLDivElement>('tabs')
  const lead = active && leadOf(active)
  useEffect(() => bringIntoView(strip.current), [strip, lead, tabs.length])
  const before = drag?.over && 'before' in drag.over ? drag.over.before : null
  return (
    <div
      ref={strip} className={styles.strip} role="tablist" aria-label={t('term.strip')} data-strip data-before={before === tabs.length || undefined}
      onWheel={(event) => { if (event.deltaX === 0) strip.current!.scrollLeft += event.deltaY }}
    >
      {tabs.map((tab, i) => {
        const id = leadOf(tab)
        const shown = leaf(lastIn(tab, recent))
        const name = tabName(tab, recent, leaf)
        const panes = Pane.terminals(tab).map(leaf)
        const { progress } = shown.shell ?? {}
        return (
          <div
            key={id} data-glide={id} role="tab" tabIndex={tab === active ? 0 : -1} aria-selected={tab === active} aria-label={name} className={styles.tab} data-testid="terminal-tab" data-before={before === i || undefined}
            data-color={tab.color} data-dragged={drag?.id === id || undefined} data-tip={shown.shell?.folder ?? shown.detail} data-tip-when={shown.shell ? undefined : 'cut'}
            onClick={() => onPick(tab)} onAuxClick={(event) => { if (event.button === 1 && !tab.pinned) onClose(tab) }} onDoubleClick={() => onAskName(tab)} onContextMenu={(event) => onMenu(event, tab)}
            onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) onPick(tab) }} onPointerDown={(event) => onDrag(event, id, name, panes.length > 1 ? 'split' : 'tab')}
          >
            <LeafIcon leaf={panes.find(({ agent }) => agent?.status === 'waiting') ?? shown} />
            {renaming === tab ? <NameField value={tab.name ?? shown.shell?.name ?? name} label={t('tabs.rename_placeholder')} onDone={(given) => onRename(tab, given)} /> : <span className="cut">{name}</span>}
            {panes.length > 1 && <small>{panes.length}</small>}
            {panes.some(({ shell }) => shell?.bell) && tab !== active && <span className={styles.bell} />}
            {tab.pinned ? <Icon name="pin" size={11} /> : <IconButton icon="x" size={18} iconSize={11} tip={t('tabs.close')} onClick={(event) => {
              event.stopPropagation()
              onClose(tab)
            }} />}
            {progress && <span className={styles.progress} data-state={progress.state} style={{ ['--part' as string]: `${progress.state === 'busy' ? 100 : progress.percent}%` }} />}
          </div>
        )
      })}
    </div>
  )
}
