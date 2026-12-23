import { Pane } from '../../../core/panes'
import { TAB_COLORS, type TerminalTab } from '../../../shared/terminals'
import { MenuItem, MenuLine, SubMenu, useCloseMenu } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { usePrefs } from '../../lib/prefs'
import { useWorkspaces } from '../workspaces/workspaces'
import { PopOutItem } from '../pop_outs/elsewhere'
import { arrange, closeOthers, closePanes, movePane, openTerminal, sideOf } from './actions'
import { POPPED } from './go'
import { type Leaf, tabName } from './leaves'
import { copyText } from './menu'
import styles from './page.module.css'
import { lastIn, leadOf, setZoomed } from './place'

/** The colours a tab can have, in a row. */
function Colors({ value, onPick }: { value: string | undefined; onPick: (color: string | null) => void }) {
  const close = useCloseMenu()
  return (
    <div className={styles.colors} role="group" aria-label={t('term.color')}>
      {[null, ...TAB_COLORS].map((color) => (
        <button
          key={color ?? 'none'} type="button" role="menuitemradio" aria-checked={(value ?? null) === color} aria-label={t(`term.color_${color ?? 'none'}`)} data-tip={t(`term.color_${color ?? 'none'}`)} data-color={color ?? undefined}
          onClick={() => {
            onPick(color)
            close()
          }}
        />
      ))}
    </div>
  )
}

interface TabMenuProps {
  root: string
  tab: TerminalTab
  tabs: readonly TerminalTab[]
  recent: readonly string[]
  onRename: () => void
}

/** What can be done with a tab. */
export function TabMenu({ root, tab, tabs, recent, onRename }: TabMenuProps) {
  const lead = leadOf(tab)
  const at = lastIn(tab, recent)
  const dress = (look: Parameters<typeof api.terminals.dress>[2]) => (): void => void attempt(() => api.terminals.dress(root, lead, look))
  return (
    <>
      <MenuItem icon="pencil" trail="F2" onClick={onRename}>{t('term.rename')}</MenuItem>
      <Colors value={tab.color} onPick={(color) => dress({ color })()} />
      <MenuItem icon={tab.pinned ? 'pin-off' : 'pin'} onClick={dress({ pinned: tab.pinned ? null : true })}>{t(tab.pinned ? 'term.unpin' : 'term.pin')}</MenuItem>
      <MenuLine />
      <MenuItem icon="square-split-horizontal" onClick={() => void openTerminal(root, { beside: sideOf(at, 'right') })}>{t('tabs.split_right')}</MenuItem>
      <MenuItem icon="square-split-vertical" onClick={() => void openTerminal(root, { beside: sideOf(at, 'down') })}>{t('tabs.split_down')}</MenuItem>
      <MenuLine />
      <MenuItem icon="hash" onClick={() => copyText(`cosmoTabId: ${lead}`)}>{t('tabs.copy_id')}</MenuItem>
      <MenuItem icon="x" disabled={tabs.every((other) => other === tab || other.pinned)} onClick={() => void closeOthers(root, tabs, tab)}>{t('tabs.close_others')}</MenuItem>
      <MenuItem icon="x" onClick={() => void closePanes(root, Pane.terminals(tab))}>{t('tabs.close')}</MenuItem>
    </>
  )
}

interface PaneItemsProps {
  root: string
  leaf: Leaf
  tab: TerminalTab
  tabs: readonly TerminalTab[]
  recent: readonly string[]
  zoomed: boolean
  name: (leaf: string) => Leaf
  onRename: () => void
  onLast: () => void
}

/** What a terminal's menu has for its place among the others. */
export function PaneItems({ root, leaf, tab, tabs, recent, zoomed, name, onRename, onLast }: PaneItemsProps) {
  const open = useWorkspaces()?.open.filter((workspace) => workspace.root !== root) ?? []
  const names = usePrefs((prefs) => prefs.sidebar.ws_names)
  const split = Pane.terminals(tab).length > 1
  const others = tabs.filter((other) => other !== tab)
  return (
    <>
      <MenuItem icon="square-split-horizontal" onClick={() => void openTerminal(root, { beside: sideOf(leaf.id, 'right') })}>{t('term.split_right')}</MenuItem>
      <MenuItem icon="square-split-vertical" onClick={() => void openTerminal(root, { beside: sideOf(leaf.id, 'down') })}>{t('term.split_down')}</MenuItem>
      {split && <MenuItem icon={zoomed ? 'minimize-2' : 'maximize-2'} onClick={() => setZoomed(root, leaf.id, !zoomed)}>{t(zoomed ? 'term.unzoom' : 'term.zoom')}</MenuItem>}
      {split && <MenuItem icon="columns-3" onClick={() => arrange(root, leaf.id, { kind: 'equalize', path: null })}>{t('term.equalize')}</MenuItem>}
      {(split || others.length > 0 || open.length > 0) && (
        <SubMenu icon="move" label={t('term.move')}>
          {split && <MenuItem icon="undo-2" onClick={onLast}>{t('term.last_pane')}</MenuItem>}
          {split && <MenuItem icon="plus" onClick={() => void movePane(root, leaf.id, null)}>{t('term.move_new_tab')}</MenuItem>}
          {others.map((other) => (
            <MenuItem key={leadOf(other)} icon="arrow-right" onClick={() => void movePane(root, leaf.id, sideOf(lastIn(other, recent), 'right'))}>{t('term.move_into', { name: tabName(other, recent, name) })}</MenuItem>
          ))}
          {POPPED === null && leaf.shell && open.map(({ root: to, name: folder }) => (
            <MenuItem key={to} icon="folder" onClick={() => void attempt(() => api.terminals.moveToWorkspace(root, leaf.id, to))}>{t('term.move_workspace', { name: names[to] || folder })}</MenuItem>
          ))}
        </SubMenu>
      )}
      {leaf.shell && <PopOutItem root={root} page={{ place: 'terminals', shell: leaf.id }} />}
      {leaf.shell && <MenuItem icon="pencil" trail="F2" onClick={onRename}>{t('term.rename')}</MenuItem>}
      <MenuItem icon="x" onClick={() => void closePanes(root, [leaf.id])}>{t(split ? 'term.close_pane' : 'term.close')}</MenuItem>
    </>
  )
}
