import { useState } from 'react'
import type { Tree } from '../../../shared/worktrees'
import { Confirm } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { treeName } from '../worktrees/names'

export function RenameTree({ root, tree, onClose }: { root: string; tree: Tree; onClose: () => void }) {
  const [name, setName] = useState(treeName(tree))
  const save = async (): Promise<void> => {
    if (name.trim() !== treeName(tree)) await api.worktrees.rename(root, tree.path, name)
  }
  return (
    <Confirm title={t('worktrees.rename')} action={t('common.save')} onConfirm={save} onClose={onClose}>
      <Field autoFocus aria-label={t('worktrees.rename')} value={name} onChange={setName} onEnter={() => void save().then(onClose)} onFocus={(event) => event.target.select()} />
    </Confirm>
  )
}
