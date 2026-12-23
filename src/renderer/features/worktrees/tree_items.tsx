import type { Tree } from '../../../shared/worktrees'
import { MenuItem, MenuLine, SubMenu } from '../../kit/menu'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo, openOverlay } from '../../lib/nav'
import { FolderItems } from './folder_items'
import { insideOf } from './order'
import { StatusItems } from './status'

export interface TreeActions {
  onOpen: () => void
  onRename: () => void
  onLinks: () => void
  onSparse: () => void
  /** With other worktrees that go too: those that are part of it. */
  onDelete: (more: readonly Tree[]) => void
}

/** Everything one can do with a worktree, wherever it is listed. `all`: those of its project. */
export function TreeItems({ root, tree, all, keys, onOpen, onRename, onLinks, onSparse, onDelete }: TreeActions & { root: string; tree: Tree; all: readonly Tree[]; keys?: boolean }) {
  const { path, is_main, gone, pinned, muted, card, comment } = tree
  const inside = insideOf(all, path)
  const hosts = all.filter((one) => !one.is_main && !one.gone && one.path !== path && !inside.includes(one))
  const partOf = (parent: string | null): Promise<void | undefined> => attempt(() => api.worktrees.setParent(root, path, parent))
  const warn = (): Promise<void | undefined> => attempt(async () => {
    const run = await api.worktrees.warn(root, path)
    toast({ title: t('radar.told_one'), tone: 'ok', actions: [{ label: t('launch.show'), run: () => goTo({ place: 'task', run }, root) }] })
  })
  return (
    <>
      <MenuItem icon="arrow-right" disabled={gone} onClick={onOpen}>{t('worktrees.go')}</MenuItem>
      <MenuItem icon="plus" disabled={gone} onClick={() => openOverlay('launcher', { root, cwd: path })}>{t('worktrees.task_here')}</MenuItem>
      <FolderItems root={root} folder={path} gone={gone} />
      <MenuLine />
      <SubMenu icon="circle-dot" label={t('side.status')}><StatusItems value={card} keys={keys} onPick={(id) => attempt(() => api.worktrees.setStatus(root, [path], id))} /></SubMenu>
      {(card || comment.trim()) && <MenuItem icon="eraser" onClick={() => attempt(() => api.worktrees.clearCard(root, path))}>{t('side.status_clear')}</MenuItem>}
      {tree.clashes.length > 0 && <MenuItem icon="git-merge" onClick={() => void warn()}>{t('worktrees.warn')}</MenuItem>}
      <MenuItem icon="pencil" onClick={onRename}>{t('worktrees.rename')}</MenuItem>
      <MenuItem icon={pinned ? 'pin-off' : 'pin'} onClick={() => attempt(() => api.worktrees.setPinned(root, path, !pinned))}>{t(pinned ? 'worktrees.unpin' : 'worktrees.pin')}</MenuItem>
      <MenuItem icon={muted ? 'bell' : 'bell-off'} onClick={() => attempt(() => api.worktrees.setMuted(root, [path], !muted))}>{t(muted ? 'side.unmute' : 'side.mute')}</MenuItem>
      {!is_main && hosts.length > 0 && <SubMenu icon="list-tree" label={t('worktrees.make_part')}>{hosts.map((one) => <MenuItem key={one.path} checked={one.path === tree.parent} onClick={() => void partOf(one.path)}>{one.name}</MenuItem>)}</SubMenu>}
      {tree.parent !== null && <MenuItem icon="ungroup" onClick={() => void partOf(null)}>{t('worktrees.on_its_own')}</MenuItem>}
      <MenuItem icon="link" onClick={onLinks}>{t('worktrees.links')}</MenuItem>
      <MenuItem icon="folder-tree" disabled={gone} onClick={onSparse}>{t('worktrees.sparse')}</MenuItem>
      {!is_main && <><MenuLine /><MenuItem icon="trash" danger onClick={() => onDelete([])}>{t('worktrees.delete')}</MenuItem></>}
      {inside.length > 0 && <MenuItem icon="trash" danger onClick={() => onDelete(inside)}>{t('worktrees.delete_with', { n: inside.length })}</MenuItem>}
    </>
  )
}
