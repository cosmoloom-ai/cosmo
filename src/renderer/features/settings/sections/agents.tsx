import { useState } from 'react'
import type { AgentKind } from '../../../../core/providers'
import { Button } from '../../../kit/button'
import { Confirm } from '../../../kit/dialog'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { openOverlay } from '../../../lib/nav'
import { AddAgent } from '../../agents/add_agent'
import { AgentSettings } from '../../agents/agent_page'
import { agentOf, useAgents } from '../../agents/agents'
import { AgentsPage } from '../../agents/agents_page'
import { SettingsPage } from '../page'

/** The coding agents; adding one, and one of them, are pages of their own. */
export default function Agents() {
  const [open, setOpen] = useState<AgentKind | 'add' | null>(null)
  const home = (): void => setOpen(null)
  if (!open) return <SettingsPage><AgentsPage onOpen={setOpen} onAdd={() => setOpen('add')} /></SettingsPage>
  if (open === 'add') return <SettingsPage key="add" title={t('agents.add')} onBack={home}><AddAgent onAdded={setOpen} /></SettingsPage>
  return <OneAgent key={open} id={open} onBack={home} />
}

function OneAgent({ id, onBack }: { id: AgentKind; onBack: () => void }) {
  const [removing, setRemoving] = useState(false)
  const agent = agentOf(useAgents(), id)
  const isAdded = useLive(live.agents.page, id)?.added
  const name = agent?.name ?? id
  const controls = (
    <>
      {isAdded && <Button small kind="danger" onClick={() => setRemoving(true)}>{t('agents.remove')}…</Button>}
      {agent?.installed && <Button small icon="plus" onClick={() => openOverlay('launcher', { agent: id })}>{t('agents.new_task')}</Button>}
    </>
  )
  return (
    <SettingsPage title={name} controls={controls} onBack={onBack}>
      <AgentSettings id={id} />
      {removing && <Confirm danger title={t('agents.remove_ask', { agent: name })} text={t('agents.remove_text')} action={t('agents.remove')} onConfirm={async () => { onBack(); await api.agents.removeOwn(id) }} onClose={() => setRemoving(false)} />}
    </SettingsPage>
  )
}
