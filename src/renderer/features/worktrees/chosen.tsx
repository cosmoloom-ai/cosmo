import type { Tree } from '../../../shared/worktrees'
import { Button, IconButton } from '../../kit/button'
import { Menu } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { StatusItems } from './status'

/** What one can do with several worktrees at once. */
export function Chosen({ root, trees, onDelete, onClear }: { root: string; trees: readonly Tree[]; onDelete: () => void; onClear: () => void }) {
  const paths = trees.map(({ path }) => path)
  const isMuted = trees.every(({ muted }) => muted)
  const [{ card }] = trees as [Tree]
  return (
    <>
      <b className="start">{t('side.selected_n', { n: trees.length })}</b>
      <Menu side="top" align="end" trigger={<Button icon="circle-dot">{t('side.status')}</Button>}><StatusItems value={trees.every((tree) => tree.card === card) ? card : null} onPick={(id) => attempt(() => api.worktrees.setStatus(root, paths, id))} /></Menu>
      <Button icon={isMuted ? 'bell' : 'bell-off'} onClick={() => attempt(() => api.worktrees.setMuted(root, paths, !isMuted))}>{t(isMuted ? 'worktrees.unmute' : 'worktrees.mute')}</Button>
      <Button icon="trash" kind="danger" onClick={onDelete}>{t(trees.length === 1 ? 'worktrees.delete' : 'side.delete_n', { n: trees.length })}</Button>
      <IconButton icon="x" tip={t('plan.clear_checked')} onClick={onClear} />
    </>
  )
}
