import { useState } from 'react'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field, Labelled } from '../../kit/field'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'

/** Adds a machine by its address. */
export function AddMachine({ onAdded, onClose }: { onAdded: (id: string) => void; onClose: () => void }) {
  const [target, setTarget] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const add = (): void => {
    if (!target.trim()) return
    api.machines.add(target, name).then((id) => {
      onClose()
      onAdded(id)
    }, (reason: unknown) => setError((reason as Error).message))
  }
  const change = (set: (value: string) => void) => (value: string): void => {
    set(value)
    setError(null)
  }
  return (
    <Dialog title={t('machines.add_title')} width={440} onClose={onClose} footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!target.trim()} onClick={add}>{t('machines.add')}</Button></>}>
      <div className="col gap16">
        <Labelled label={t('machines.address')} hint={t('machines.address_hint')} error={error}><Field autoFocus className="mono" data-testid="machine-address" value={target} onChange={change(setTarget)} onEnter={add} invalid={error !== null} placeholder={t('machines.address_example')} /></Labelled>
        <Labelled label={t('machines.name')} hint={t('machines.name_hint')}><Field data-testid="machine-name" value={name} onChange={change(setName)} onEnter={add} /></Labelled>
      </div>
    </Dialog>
  )
}
