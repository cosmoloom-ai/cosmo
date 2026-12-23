import { useState } from 'react'
import type { Tree } from '../../../shared/worktrees'
import { Button, IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field, Labelled } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './worktrees.module.css'

/** The pull requests, issues and tickets a worktree is for: to open, to add, to take away. */
export function Links({ root, tree, onClose }: { root: string; tree: Tree | undefined; onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  if (!tree) return null
  const { path, name, links } = tree
  const add = async (): Promise<void> => {
    if (!url.trim()) return
    try {
      await api.worktrees.link(root, path, url.trim())
      setUrl('')
    } catch {
      setError(t('side.link_bad'))
    }
  }
  return (
    <Dialog title={t('worktrees.links_of', { name })} width={480} onClose={onClose} footer={<Button kind="primary" disabled={!url.trim()} onClick={() => void add()}>{t('side.link_add')}</Button>}>
      <div className={styles.links}>
        {links.length === 0 && <p>{t('side.links_none')}</p>}
        {links.map(({ url: address, key, group }) => (
          <div key={address}>
            <button type="button" data-tip={address} onClick={() => attempt(() => api.app.openLink(address))}><Icon name={group === 'review' ? 'git-pull-request' : 'circle-dot'} size={14} />{key && <b>{key}</b>}<span className="cut dim">{address}</span></button>
            <IconButton icon="x" size={26} tip={t('side.link_remove')} onClick={() => attempt(() => api.worktrees.unlink(root, path, address))} />
          </div>
        ))}
        <Labelled label={t('side.link_add')} error={error}>
          <Field autoFocus value={url} placeholder={t('side.link_placeholder')} aria-label={t('side.link_add')} onEnter={() => void add()} onChange={(next) => {
            setUrl(next)
            setError(null)
          }} />
        </Labelled>
      </div>
    </Dialog>
  )
}
