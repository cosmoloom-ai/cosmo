import { useEffect, useState } from 'react'
import type { SparseState } from '../../../shared/trees'
import type { Tree } from '../../../shared/worktrees'
import { Button, IconButton } from '../../kit/button'
import { Field, Labelled, TextArea } from '../../kit/field'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './worktrees.module.css'

/** Which folders of the repository a worktree has: all, or a few of a large one. Lists of folders can be kept for the next. */
export function Sparse({ root, tree: { path }, onDone }: { root: string; tree: Tree; onDone: () => void }) {
  const [state, setState] = useState<SparseState | null>(null)
  const [folders, setFolders] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const read = async (): Promise<void> => {
    const now = await api.trees.sparse(root, path)
    setState(now)
    return void 0
  }
  useEffect(() => {
    let current = true
    void attempt(() => api.trees.sparse(root, path)).then((now) => {
      if (!now || !current) return
      setState(now)
      setFolders((now.current ?? []).join('\n'))
    })
    return () => {
      current = false
    }
  }, [root, path])
  if (!state) return null
  const apply = (text: string): Promise<void | undefined> => attempt(async () => {
    setBusy(true)
    try {
      await api.trees.setSparse(root, path, text)
      toast({ title: t(text.trim() ? 'worktrees.sparse_done' : 'worktrees.sparse_all_done'), tone: 'ok' })
      onDone()
    } finally {
      setBusy(false)
    }
  })
  const keep = (): Promise<void | undefined> => attempt(async () => {
    const same = state.presets.find((preset) => preset.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase())
    await api.trees.savePreset(root, same?.id ?? null, name, folders)
    setName('')
    await read()
  })
  return (
    <div className={styles.sparse}>
      <p>{t(state.current === null ? 'worktrees.sparse_now_all' : 'worktrees.sparse_now_some', { n: state.current?.length ?? 0 })}</p>
      {state.presets.length > 0 && (
        <div className={styles.presets} role="group" aria-label={t('worktrees.sparse_kept')}>
          {state.presets.map((preset) => (
            <span key={preset.id}>
              <button type="button" data-tip={preset.directories.join('\n')} onClick={() => setFolders(preset.directories.join('\n'))}>{preset.name}</button>
              <IconButton icon="x" size={22} tip={t('worktrees.sparse_forget', { name: preset.name })} onClick={() => attempt(async () => {
                await api.trees.deletePreset(root, preset.id)
                await read()
              })} />
            </span>
          ))}
        </div>
      )}
      <Labelled label={t('worktrees.sparse_folders')} hint={t('worktrees.sparse_hint')}><TextArea autoFocus rows={6} value={folders} onChange={setFolders} placeholder={'packages/app\npackages/ui'} /></Labelled>
      <div className={styles.sparseFoot}>
        <Field small className={styles.presetName} aria-label={t('worktrees.sparse_name')} placeholder={t('worktrees.sparse_name')} value={name} onChange={setName} onEnter={() => name.trim() && folders.trim() && void keep()} />
        <Button disabled={!name.trim() || !folders.trim()} onClick={() => void keep()}>{t('worktrees.sparse_keep')}</Button>
        <span className="grow" />
        {state.current !== null && <Button disabled={busy} onClick={() => void apply('')}>{t('worktrees.sparse_everything')}</Button>}
        <Button kind="primary" disabled={busy || !folders.trim()} onClick={() => void apply(folders)}>{t('worktrees.sparse_apply')}</Button>
      </div>
    </div>
  )
}
