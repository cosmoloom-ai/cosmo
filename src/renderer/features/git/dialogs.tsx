import { type ReactNode, useState } from 'react'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Note } from '../../kit/text'
import { t } from '../../lib/i18n'

interface NameDialogProps {
  title: string
  label: string
  value?: string
  action: string
  run: (name: string) => Promise<unknown>
  onClose: () => void
  children?: ReactNode
}

/** Asks for a name; what is wrong with it stands under it. */
export function NameDialog({ title, label, value = '', action, run, onClose, children }: NameDialogProps) {
  const [name, setName] = useState(value)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      await run(name.trim())
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog keep title={title} width={420} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!name.trim() || busy} onClick={() => void save()}>{action}</Button></>}>
      <div className="col gap8">
        <Field autoFocus value={name} onChange={(next) => (setName(next), setError(null))} aria-label={label} placeholder={label} onEnter={() => void save()} />
        {children}
        {error && <Note tone="err">{error}</Note>}
      </div>
    </Dialog>
  )
}
