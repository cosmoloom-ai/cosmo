import type { WorkspaceInfo } from '../../../shared/app'
import { parseChord, showChord } from '../../../shared/chord'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, MenuTitle } from '../../kit/menu'
import { Kbd } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { MAC, runCommand, useCommand, useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { openOverlay } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'
import { CloseProject } from './close_project'
import { askTrust } from './trust'
import styles from './workspaces.module.css'
import { chooseFolder, openFolder, switchTo, useWorkspaceName, useWorkspaces } from './workspaces'

/** A project's sign: the user's emoji for it, or its first letter, on the user's colour. */
export function Tile({ workspace }: { workspace: Pick<WorkspaceInfo, 'root' | 'name'> }) {
  const name = useWorkspaceName(workspace)
  const icon = usePrefs((prefs) => prefs.sidebar.ws_icons[workspace.root])
  const color = usePrefs((prefs) => prefs.sidebar.ws_colors[workspace.root])
  return <span className={styles.tile} style={color ? { background: `color-mix(in srgb, ${color} 24%, transparent)`, color } : undefined}>{icon || name[0]?.toLocaleUpperCase()}</span>
}

const Entry = ({ workspace, on, n }: { workspace: WorkspaceInfo; on: boolean; n: number }) => (
  <MenuItem lead={<Tile workspace={workspace} />} checked={on} trail={!on && n < 9 && <Kbd>{showChord(parseChord(`Mod+${n + 1}`), MAC)}</Kbd>} onClick={() => switchTo(workspace.root)}>{useWorkspaceName(workspace)}</MenuItem>
)

/** Which project the window shows: a menu with those that are open, and the way to open and close one. */
export function Switcher({ current }: { current: WorkspaceInfo }) {
  const list = useWorkspaces()!
  const name = useWorkspaceName(current)
  const openKeys = useKeys('app.openFolder')
  const treeKeys = useKeys('worktree.new')
  useCommand('workspace.select', (n) => {
    const wanted = list.open[n as number]
    if (!wanted) return false
    switchTo(wanted.root)
  })
  return (
    <>
      <Menu style={{ minWidth: 'min(280px, 100vw)' }} trigger={<button type="button" className={styles.project} data-testid="project" aria-label={t('project.switch')}><Tile workspace={current} /><b className="cut">{name}</b><Icon name="chevrons-up-down" size={14} /></button>}>
        {list.open.map((workspace, i) => <Entry key={workspace.root} workspace={workspace} on={workspace.root === current.root} n={i} />)}
        <MenuLine />
        {current.git && <MenuItem icon="folder-git-2" trail={treeKeys && <Kbd>{treeKeys}</Kbd>} onClick={() => openOverlay('worktree')}>{t('worktrees.title')}</MenuItem>}
        <MenuItem icon="folder-open" trail={openKeys && <Kbd>{openKeys}</Kbd>} onClick={chooseFolder}>{t('project.open_other')}</MenuItem>
        <MenuItem icon="x" onClick={() => runCommand('workspace.close')}>{t('project.close', { name })}</MenuItem>
        {list.recent.length > 0 && <><MenuLine /><MenuTitle>{t('project.recent')}</MenuTitle></>}
        {list.recent.slice(0, 5).map(({ path, name: folder, shown }) => <MenuItem key={path} icon="folder" hint={shown} onClick={() => openFolder(path)}>{folder}</MenuItem>)}
      </Menu>
      <CloseProject current={current} />
      {!current.trusted && (
        <div className={styles.untrusted}><span>{t('project.untrusted')}</span><Button small onClick={() => attempt(() => askTrust(current.root))}>{t('project.trust')}</Button></div>
      )}
    </>
  )
}
