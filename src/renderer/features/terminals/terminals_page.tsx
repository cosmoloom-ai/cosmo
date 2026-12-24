import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { Pane, paneSession } from '../../../core/panes'
import type { TerminalTab } from '../../../shared/terminals'
import type { PageProps } from '../../app/pages'
import { PageHead } from '../../app/page_head'
import { IconButton } from '../../kit/button'
import { Menu, MenuItem, MenuLine, useContextMenu } from '../../kit/menu'
import { Cut } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { runCommand, useCommand, useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { closePanes, openTerminal, renameTab } from './actions'
import { useTerminalCommands } from './commands'
import { useDrag } from './drag'
import { inFloating, useFloatingShown } from './floating'
import { POPPED } from './go'
import { Landing } from './landing'
import { NewMenu } from './new_menu'
import styles from './page.module.css'
import { PaneView, Pictures } from './pane'
import { PaneArea } from './pane_area'
import { activate, byUse, keepKeyboard, lastIn, leadOf, refocus, setZoomed, stepTab, tabOf } from './place'
import { Strip } from './strip'
import { Switcher } from './switcher'
import { PaneItems, TabMenu } from './tab_menu'
import { useTerminalSettings } from './terminal'
import { type Terminals, useTerminals } from './use_terminals'

/** The place "Terminals": the shells of the workspace, and its agents when the user wants to watch them, in tabs and splits. */
export default function TerminalsPage({ workspace: { root }, page: { shell } }: PageProps<'terminals'>) {
  const terminals = useTerminals(root, true)
  // Somebody sent the user to one.
  useEffect(() => {
    if (shell) activate(root, shell)
  }, [root, shell])
  return <TerminalTabs root={root} terminals={terminals} />
}

export const projectOf = (root: string): string => root.split(/[\\/]/).at(-1)!

/** The tabs and panes of one workspace: in the page, or in a window of their own. */
export function TerminalTabs({ root, terminals }: { root: string; terminals: Terminals }) {
  const { known, tabs, tab, active, recent, zoomed, focus, leaf } = terminals
  const settings = useTerminalSettings()
  const [naming, setNaming] = useState<{ tab: string } | { pane: string } | null>(null)
  const pick = (next: TerminalTab | null): void => { if (next) activate(root, lastIn(next, recent)) }
  const split = tab !== null && 'split' in tab.node

  // The floating terminal went, and who had the keyboard before it is gone too.
  const covered = useFloatingShown()
  useEffect(() => {
    if (!covered && document.activeElement === document.body) refocus(root)
  }, [covered, root])

  // ---- names ----
  const rename = (): void => { if (active) setNaming(split ? { pane: active } : { tab: active }) }
  const named = (work: Promise<unknown>): void => {
    setNaming(null)
    void work.then(() => refocus(root))
  }
  const nameTab = (target: TerminalTab, name: string | null): void => named(name === null ? Promise.resolve() : renameTab(root, target, name))
  const namePane = (id: string, name: string | null): void => named(name === null ? Promise.resolve() : attempt(() => api.terminals.rename(root, id, name.trim() || null)))
  const renaming = naming && 'tab' in naming ? (tabOf(tabs, naming.tab) ?? null) : null

  // ---- keys ----
  useTerminalCommands(root, terminals, () => !inFloating(), rename)
  const close = (target: TerminalTab): Promise<void> => closePanes(root, Pane.terminals(target))
  const isSession = (one: TerminalTab): boolean => paneSession(leadOf(one)) !== null
  const step = (by: 1 | -1, same: boolean) => () => { if (tab && active) pick(stepTab(tabs, active, by, same ? (other) => isSession(other) === isSession(tab) : undefined)) }
  useCommand('tab.nextAllTypes', step(1, false))
  useCommand('tab.previousAllTypes', step(-1, false))
  useCommand('tab.nextSameType', step(1, true))
  useCommand('tab.previousSameType', step(-1, true))
  useCommand('tab.newTerminal', () => void openTerminal(root))
  useCommand('terminal.new', () => void openTerminal(root))
  useCommand('tabGroup.close', () => (tab ? void close(tab) : false))
  useCommand('tab.splitRight', () => runCommand('pane.splitRight'))
  useCommand('tab.splitDown', () => runCommand('pane.splitDown'))

  // ---- the last used ones, while Ctrl is held ----
  const [switching, setSwitching] = useState<{ tabs: TerminalTab[]; at: number } | null>(null)
  const turn = (by: 1 | -1) => () => {
    if (switching) return setSwitching({ ...switching, at: (switching.at + by + switching.tabs.length) % switching.tabs.length })
    if (tabs.length > 1) setSwitching({ tabs: byUse(tabs, recent), at: by > 0 ? 1 : tabs.length - 1 })
  }
  useCommand('tab.previousRecent', turn(1))
  useCommand('tab.previous', turn(-1), switching !== null)

  const { drag, start } = useDrag(root, tabs)
  const [tabMenu, openTabMenu] = useContextMenu<TerminalTab>((target) => <TabMenu root={root} tab={target} tabs={tabs} recent={recent} onRename={() => setNaming({ tab: leadOf(target) })} />)
  const lastPane = useCallback((): void => {
    const [, ...others] = recent.filter((id) => tab && Pane.contains(tab, id))
    if (others[0]) activate(root, others[0])
  }, [root, recent, tab])

  const pane = (id: string): ReactNode => {
    const shown = leaf(id)
    return (
      <PaneView
        root={root} leaf={shown} focus={id === active ? focus : 0} split={split && !zoomed} zoomed={zoomed === id} veil={settings?.pane_veil ?? true} renaming={naming !== null && 'pane' in naming && naming.pane === id}
        onFocus={() => activate(root, id, false)} onClose={() => void closePanes(root, [id])} onRename={(name) => namePane(id, name)}
        onZoom={() => {
          setZoomed(root, id, zoomed !== id)
          activate(root, id)
        }}
        onDrag={start}
        menu={tab && <PaneItems root={root} leaf={shown} tab={tab} tabs={tabs} recent={recent} zoomed={zoomed === id} name={leaf} onRename={rename} onLast={lastPane} />}
      />
    )
  }
  const newKeys = useKeys('tab.newTerminal')
  const splitKeys = useKeys('pane.splitRight')
  return (
    <div className={styles.page} data-context="tabs terminal" data-testid="terminals" onMouseDown={keepKeyboard}>
      <PageHead
        title={tabs.length || !known ? undefined : POPPED === null ? t('place.terminals') : projectOf(root)}
        controls={
          <>
            {/* With several panes each has them in its own head. */}
            {active && !split && !zoomed && <Pictures at={{ root, id: active }} />}
            {tab && <IconButton icon="square-split-horizontal" tip={splitKeys ? `${t('tabs.split_right')} · ${splitKeys}` : t('tabs.split_right')} onClick={() => runCommand('pane.splitRight')} />}
            <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('term.actions')} />}>
              {tab && <MenuItem icon="square-split-vertical" onClick={() => runCommand('pane.splitDown')}>{t('tabs.split_down')}</MenuItem>}
              {split && <MenuItem icon="columns-3" onClick={() => void attempt(() => api.terminals.arrange(root, leadOf(tab), { kind: 'equalize', path: null }))}>{t('term.equalize')}</MenuItem>}
              {tab && <MenuLine />}
              {POPPED === null && <MenuItem icon="app-window" onClick={() => runCommand('tabs.popOut')}>{t('pop.out')}</MenuItem>}
              {POPPED !== null && <MenuItem icon="undo-2" onClick={() => void api.popOuts.close(root, { place: 'terminals', shell: null })}>{t('pop.back')}</MenuItem>}
              {POPPED === null && <MenuItem icon="terminal" onClick={() => runCommand('terminal.floating')}>{t('term.floating')}</MenuItem>}
            </Menu>
          </>
        }
      >
        {tabs.length > 0 && (
          <>
            {POPPED !== null && <span className={styles.project}><Cut>{projectOf(root)}</Cut></span>}
            <Strip
              tabs={tabs} active={tab} recent={recent} leaf={leaf} renaming={renaming} drag={drag} onPick={pick} onClose={(target) => void close(target)} onRename={nameTab}
              onAskName={(target) => setNaming({ tab: leadOf(target) })} onMenu={openTabMenu} onDrag={start}
            />
            <span className={styles.new}>
              <IconButton icon="plus" size={26} tip={newKeys ? `${t('term.new')} · ${newKeys}` : t('term.new')} onClick={() => void openTerminal(root)} />
              <Menu trigger={<IconButton icon="chevron-down" size={18} iconSize={11} tip={t('term.new_menu')} />}><NewMenu root={root} /></Menu>
            </span>
          </>
        )}
      </PageHead>
      {tab ? <PaneArea root={root} tab={tab} zoomed={zoomed} drag={drag} pane={pane} /> : known && <Landing root={root} />}
      {drag && <div className={styles.ghost} style={{ left: drag.x + 12, top: drag.y + 10 }}>{drag.label}</div>}
      {switching && (
        <Switcher
          tabs={switching.tabs} at={switching.at} recent={recent} leaf={leaf} onAt={(at) => setSwitching({ ...switching, at })}
          onDone={(target) => {
            setSwitching(null)
            pick(target && tabs.find((one) => leadOf(one) === leadOf(target)) || null)
          }}
        />
      )}
      {tabMenu}
    </div>
  )
}
