import { useState } from 'react'
import type { AgentKind } from '../../../../core/providers'
import { Button } from '../../../kit/button'
import { t } from '../../../lib/i18n'
import { openOverlay } from '../../../lib/nav'
import { AgentSettings } from '../../agents/agent_page'
import { agentOf, useAgents } from '../../agents/agents'
import { AgentsPage } from '../../agents/agents_page'
import { SettingsPage } from '../page'

/** The coding agents, and one of them when it is opened. */
export default function Agents() {
  const [open, setOpen] = useState<AgentKind | null>(null)
  const agent = agentOf(useAgents(), open ?? '')
  if (!open) return <SettingsPage><AgentsPage onOpen={setOpen} /></SettingsPage>
  return <SettingsPage title={agent?.name ?? open} controls={agent?.installed && <Button small icon="plus" onClick={() => openOverlay('launcher', { agent: open })}>{t('agents.new_task')}</Button>} onBack={() => setOpen(null)}><AgentSettings id={open} /></SettingsPage>
}
