import { type ReactNode, useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { Pane } from '../../../core/panes'
import { FLOATING, type TerminalTab } from '../../../shared/terminals'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { Menu, useContextMenu } from '../../kit/menu'
import { Grip } from '../../kit/split'
import { useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import { closePanes, openTerminal, renameTab } from './actions'
import { useTerminalCommands } from './commands'
import { useDrag } from './drag'
import styles from './floating.module.css'
import { NewMenu } from './new_menu'
import { PaneView, Pictures } from './pane'
import { PaneArea } from './pane_area'
import { activate, keepKeyboard, lastIn, leadOf, refocus, setZoomed, tabOf } from './place'
import { Strip } from './strip'
import { PaneItems, TabMenu } from './tab_menu'
import { useTerminalSettings } from './terminal'
import { useTerminals } from './use_terminals'

interface Floating {
  shown: boolean
  wide: boolean
  /** Who had the keyboard before it came. */
  owner: Element | null
}
const useFloating = create<Floating>(() => ({ shown: false, wide: false, owner: null }))
export const useFloatingShown = (): boolean => useFloating(({ shown }) => shown)
const panel = (): HTMLElement | null => document.querySelector('[data-floating]')
/** Whether the keyboard is in it. */
export const inFloating = (): boolean => panel()?.contains(document.activeElement) ?? false

/** Shows it with the keyboard; hides it when it has the keyboard already. */
export function toggleFloating(): void {
  const { shown } = useFloating.getState()
  if (shown && inFloating()) hide()
  else if (shown) refocus(FLOATING)
  else {
    useFloating.setState({ shown: true, owner: document.activeElement })
    refocus(FLOATING)
  }
}
function hide(): void {
  const { owner } = useFloating.getState()
  useFloating.setState({ shown: false, owner: null })
  if (owner instanceof HTMLElement && owner.isConnected) owner.focus()
}

const SIZE = 'floating terminal size'
const LEAST = { width: 380, height: 200 }
const readSize = (): { width: number; height: number } => ({ width: 720, height: 400, ...(JSON.parse(localStorage.getItem(SIZE) ?? '{}') as object) })

/** The terminal that lies over every page and belongs to no workspace. */
export function FloatingTerminal() {
  return useFloatingShown() ? <Panel /> : null
}

function Panel() {
  const wide = useFloating((state) => state.wide)
  const terminals = useTerminals(FLOATING, true)
  const { known, tabs, tab, active, recent, zoomed, focus, leaf } = terminals
  const settings = useTerminalSettings()
  const [size, setSize] = useState(readSize)
  const [naming, setNaming] = useState<string | null>(null)
  const split = tab !== null && 'split' in tab.node

  // It opens with a terminal in it, and goes when its last one ends.
  const opened = useRef(false)
  useEffect(() => {
    if (!known) return
    if (tabs.length) opened.current = true
    else if (opened.current) hide()
    else {
      opened.current = true
      void openTerminal(FLOATING)
    }
  }, [known, tabs.length])

  const rename = (): void => setNaming(active)
  const named = (work: Promise<unknown>): void => {
    setNaming(null)
    void work.then(() => refocus(FLOATING))
  }
  useTerminalCommands(FLOATING, terminals, inFloating, rename)
  const [tabMenu, openTabMenu] = useContextMenu<TerminalTab>((target) => <TabMenu root={FLOATING} tab={target} tabs={tabs} recent={recent} onRename={() => setNaming(leadOf(target))} />)
  const { drag, start } = useDrag(FLOATING, tabs)

  const from = useRef(size)
  const resize = (side: 'width' | 'height') => (delta: number): void => setSize((now) => ({ ...now, [side]: Math.max(from.current[side] - delta, LEAST[side]) }))
  const grip = (side: 'width' | 'height'): ReactNode => (
    <Grip orientation={side === 'width' ? 'vertical' : 'horizontal'} label={t('term.floating_size')} onStart={() => void (from.current = size)} onDrag={resize(side)} onEnd={() => setSize((now) => {
      localStorage.setItem(SIZE, JSON.stringify(now))
      return now
    })} />
  )
  const keys = useKeys('terminal.floating')
  return (
    <div ref={useLeave<HTMLDivElement>()} className={styles.panel} data-floating data-testid="floating" data-context="terminal" data-wide={wide || undefined} style={wide ? undefined : size} role="region" aria-label={t('term.floating')} onMouseDown={keepKeyboard}>
      {!wide && <><div className={styles.top}>{grip('height')}</div><div className={styles.left}>{grip('width')}</div></>}
      <header className={styles.head}>
        <Strip
          tabs={tabs} active={tab} recent={recent} leaf={leaf} renaming={naming === null ? null : (tabOf(tabs, naming) ?? null)} drag={drag} onPick={(next) => activate(FLOATING, lastIn(next, recent))}
          onClose={(target) => void closePanes(FLOATING, Pane.terminals(target))} onRename={(target, name) => named(name === null ? Promise.resolve() : renameTab(FLOATING, target, name))}
          onAskName={(target) => setNaming(leadOf(target))} onMenu={openTabMenu} onDrag={start}
        />
        <IconButton icon="plus" size={24} tip={t('term.new')} onClick={() => void openTerminal(FLOATING)} />
        <Menu trigger={<IconButton icon="chevron-down" size={18} iconSize={11} tip={t('term.new_menu')} />}><NewMenu root={FLOATING} /></Menu>
        <span className="grow" />
        {active && !split && !zoomed && <Pictures at={{ root: FLOATING, id: active }} />}
        <IconButton icon={wide ? 'minimize-2' : 'maximize-2'} size={24} tip={t(wide ? 'term.floating_small' : 'term.floating_wide')} onClick={() => useFloating.setState({ wide: !wide })} />
        <IconButton icon="minus" size={24} tip={keys ? `${t('term.floating_hide')} · ${keys}` : t('term.floating_hide')} onClick={hide} />
      </header>
      {tab && <PaneArea
        root={FLOATING} tab={tab} zoomed={zoomed} drag={drag} pane={(id) => (
          <PaneView
            root={FLOATING} leaf={leaf(id)} focus={id === active ? focus : 0} split={split && !zoomed} zoomed={zoomed === id} veil={settings?.pane_veil ?? true} renaming={false}
            onFocus={() => activate(FLOATING, id, false)} onClose={() => void closePanes(FLOATING, [id])} onRename={() => {}} onDrag={start}
            onZoom={() => {
              setZoomed(FLOATING, id, zoomed !== id)
              activate(FLOATING, id)
            }}
            menu={<PaneItems root={FLOATING} leaf={leaf(id)} tab={tab} tabs={tabs} recent={recent} zoomed={zoomed === id} name={leaf} onRename={rename} onLast={() => {
              const last = recent.filter((other) => Pane.contains(tab, other))[1]
              if (last) activate(FLOATING, last)
            }} />}
          />
        )}
      />}
      {drag && <div className={styles.ghost} style={{ left: drag.x + 12, top: drag.y + 10 }}>{drag.label}</div>}
      {tabMenu}
    </div>
  )
}

/** While it is hidden: that it is there, and how many terminals run in it. */
export function FloatingButton({ pill }: { pill?: boolean }) {
  const shown = useFloatingShown()
  const keys = useKeys('terminal.floating')
  const running = useLive(live.terminals.list, FLOATING)?.terminals.length ?? 0
  if (shown || !running) return null
  const tip = t('term.floating_n', { n: running })
  return (
    <button type="button" className={pill ? styles.pill : styles.button} data-testid="floating-button" aria-label={tip} data-tip={keys ? `${tip} · ${keys}` : tip} onClick={toggleFloating}>
      <Icon name="terminal" size={14} />{running}
    </button>
  )
}
