import { useEffect, useRef, useState } from 'react'
import type { MachineInfo, RemoteFolder } from '../../../shared/machines'
import { Button, IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Busy } from '../../kit/status'
import { Cut } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { showWorkspace } from '../../lib/nav'
import styles from './machines.module.css'

const above = (path: string): string => path.replace(/\/[^/]*$/, '') || '/'
const inside = (path: string, name: string): string => (path.endsWith('/') ? path : `${path}/`) + name

/** Opens a folder of another machine as a workspace: typed, or found by walking through its folders. */
export function OpenRemoteFolder({ machine: { id, name }, onClose }: { machine: MachineInfo; onClose: () => void }) {
  const [typed, setTyped] = useState('~')
  const [now, setNow] = useState<RemoteFolder | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Only the last answer counts: one on a slow line may come after the next was asked. */
  const asked = useRef(0)

  const show = (path: string): void => {
    const mine = ++asked.current
    setBusy(true)
    setTyped(path)
    const settle = (found: RemoteFolder | null, why: string | null): void => {
      if (mine !== asked.current) return
      setBusy(false)
      setError(why)
      if (!found) return
      setNow(found)
      setTyped(found.path)
    }
    api.machines.folder(id, path).then((found) => settle(found, found ? null : t('machines.no_folder', { path, name })), (reason: unknown) => settle(null, (reason as Error).message))
  }
  const first = useRef(show)
  useEffect(() => {
    first.current('~')
    return () => void asked.current++
  }, [])

  const open = (): void => void attempt(async () => {
    const root = await api.machines.openFolder(id, typed.trim())
    onClose()
    showWorkspace(root)
  })
  const isHere = now?.path === typed.trim()
  return (
    <Dialog title={t('machines.open_folder_on', { name })} width={520} onClose={onClose} footer={
      <><span className={`start ${styles.wait}`}>{busy && <Busy>{t('machines.state_checking')}</Busy>}</span><Button onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!typed.trim() || error !== null} onClick={open}>{t('common.open')}</Button></>
    }>
      <div className="col gap12">
        <div className="row gap4">
          <IconButton icon="arrow-up" tip={t('machines.folder_up')} disabled={!now || now.path === '/'} onClick={() => show(above(now!.path))} />
          <Field autoFocus className="mono grow" data-testid="remote-folder" aria-label={t('machines.folder')} value={typed} onChange={(value) => { setTyped(value); setError(null) }} onEnter={() => (isHere ? open() : show(typed.trim() || '~'))} invalid={error !== null} />
        </div>
        {error && <p role="alert" className={styles.failed}>{error}</p>}
        <ul className={styles.folders} aria-busy={busy}>
          {now?.folders.map((folder) => (
            <li key={folder.name}><button type="button" onClick={() => show(inside(now.path, folder.name))}><Icon name={folder.git ? 'folder-git-2' : 'folder'} size={14} /><Cut>{folder.name}</Cut>{folder.git && <small>{t('machines.repository')}</small>}</button></li>
          ))}
          {now?.folders.length === 0 && <li className={styles.none}>{t('machines.no_subfolders')}</li>}
        </ul>
      </div>
    </Dialog>
  )
}
