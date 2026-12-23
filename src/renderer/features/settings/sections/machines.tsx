import { useState } from 'react'
import { Button } from '../../../kit/button'
import { Confirm } from '../../../kit/dialog'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { AddMachine } from '../../machines/add_dialog'
import { MachinePage } from '../../machines/machine_page'
import { MachinesPage } from '../../machines/machines_page'
import { SettingsPage } from '../page'

/** The other computers to work on; each is a page of its own. */
export default function Machines() {
  const machines = useLive(live.machines.list, { reach: true })
  const [open, setOpen] = useState<string | null>(null)
  const [asking, setAsking] = useState<'add' | 'remove' | null>(null)
  if (!machines) return <SettingsPage intro={t('machines.intro')}>{null}</SettingsPage>
  const home = (): void => setOpen(null)
  const close = (): void => setAsking(null)
  const machine = machines.find(({ id }) => id === open)
  if (!machine) {
    return (
      <SettingsPage intro={t('machines.intro')}>
        <MachinesPage machines={machines} onOpen={setOpen} onAdd={() => setAsking('add')} />
        {asking === 'add' && <AddMachine onAdded={setOpen} onClose={close} />}
      </SettingsPage>
    )
  }
  return (
    <SettingsPage key={machine.id} title={machine.name} onBack={home} controls={<Button small kind="danger" onClick={() => setAsking('remove')}>{t('machines.remove')}…</Button>}>
      <MachinePage machine={machine} />
      {asking === 'remove' && <Confirm danger title={t('machines.remove_ask', { name: machine.name })} text={t('machines.remove_text')} action={t('machines.remove')} onConfirm={async () => { await api.machines.remove(machine.id); home() }} onClose={close} />}
    </SettingsPage>
  )
}
