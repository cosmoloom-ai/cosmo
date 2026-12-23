import { useState } from 'react'
import { Button, IconButton } from '../../../kit/button'
import { Confirm } from '../../../kit/dialog'
import { Empty } from '../../../kit/text'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { openOverlay, useRoot } from '../../../lib/nav'
import { CrewList } from '../../crews/crew_list'
import { useCrew } from '../../crews/crews'
import { CrewEditor } from '../../crews/editor'
import { SettingsPage } from '../page'

/** The crews of the project on screen, and one of them when it is opened. */
export default function Crews() {
  const root = useRoot()
  const [open, setOpen] = useState<string | null>(null)
  if (!root) return <SettingsPage><Empty icon="users" title={t('crew.empty')} hint={t('crew.no_project')} /></SettingsPage>
  if (open) return <OneCrew root={root} id={open} onBack={() => setOpen(null)} />
  return <SettingsPage intro={t('crew.intro')}><CrewList root={root} onOpen={setOpen} /></SettingsPage>
}

function OneCrew({ root, id, onBack }: { root: string; id: string; onBack: () => void }) {
  const [crew, change] = useCrew(root, id)
  const [removing, setRemoving] = useState(false)
  if (!crew) return <SettingsPage title={t('crew.edit')} onBack={onBack}>{null}</SettingsPage>
  const controls = (
    <>
      <IconButton icon="trash" tip={t('crew.delete')} onClick={() => setRemoving(true)} />
      <Button small icon="plus" onClick={() => openOverlay('launcher', { crew: id })}>{t('agents.new_task')}</Button>
    </>
  )
  return (
    <SettingsPage title={crew.name || t('crew.unnamed')} onBack={onBack} controls={controls}>
      <CrewEditor crew={crew} onChange={change} />
      {removing && <Confirm danger title={t('crew.delete_ask', { name: crew.name })} text={t('crew.delete_text')} action={t('crew.delete')} onConfirm={async () => { await api.crews.remove(root, id); onBack() }} onClose={() => setRemoving(false)} />}
    </SettingsPage>
  )
}
