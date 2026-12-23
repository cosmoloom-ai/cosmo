import { MenuItem, SubMenu } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { useEditors } from '../code/file_menu'

/** What can be done with a folder agents work in: a terminal in it, and the other programs that show it. */
export function FolderItems({ root, folder, gone }: { root: string; folder: string; gone?: boolean }) {
  const editors = useEditors()
  return (
    <>
      <MenuItem icon="square-terminal" disabled={gone} onClick={() => attempt(async () => goTo({ place: 'terminals', shell: await api.terminals.open(root, { folder }) }, root))}>{t('worktrees.terminal')}</MenuItem>
      <MenuItem icon="folder-open" disabled={gone} onClick={() => attempt(() => api.files.reveal(folder, ''))}>{t('worktrees.show_folder')}</MenuItem>
      {editors.length > 0 && !gone && <SubMenu icon="external-link" label={t('side.open_in')}>{editors.map(({ id, label }) => <MenuItem key={id} onClick={() => attempt(() => api.files.openIn(folder, '', id))}>{label}</MenuItem>)}</SubMenu>}
      <MenuItem icon="copy" onClick={() => void navigator.clipboard.writeText(folder)}>{t('worktrees.copy_path')}</MenuItem>
    </>
  )
}
