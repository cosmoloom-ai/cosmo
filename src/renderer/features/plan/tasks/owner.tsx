import type { ReactElement } from 'react'
import type { TaskInfo, TaskOwner } from '../../../../shared/tasks'
import { Menu, MenuItem, MenuTitle } from '../../../kit/menu'
import { AgentGlyph, CrewGlyph } from '../../../kit/status'
import { t } from '../../../lib/i18n'
import { agentOf, offered, startChoice, useAgents } from '../../agents/agents'
import { crewText, useCrews } from '../../crews/crews'

type Owned = Pick<TaskInfo, 'crew' | 'agent'>

/** Who a task is for, in words. */
export function useOwner(root: string, task: Owned): { name: string; glyph: ReactElement | null } {
  const agents = useAgents()
  const crews = useCrews(root)
  if (task.crew) {
    const crew = crews?.find(({ id }) => id === task.crew)
    return { name: crew?.name ?? t('plan.crew_gone'), glyph: crew?.badge ? <CrewGlyph badge={crew.badge} size={16} /> : null }
  }
  const agent = agentOf(agents, task.agent?.agent ?? agents?.default_agent ?? '')
  return { name: agent?.name ?? '', glyph: agent ? <AgentGlyph agent={agent.id} name={agent.name} size={16} /> : null }
}

/** Gives a task, or several, to a crew or an agent. */
export function OwnerMenu({ root, value, onChange, trigger }: { root: string; value: Owned | null; onChange: (owner: TaskOwner) => void; trigger: ReactElement<{ popoverTarget?: string }> }) {
  const agents = useAgents()
  const crews = useCrews(root) ?? []
  const usual = agentOf(agents, agents?.default_agent ?? '')
  return (
    <Menu align="end" trigger={trigger}>
      <MenuItem icon="bot" checked={value ? !value.crew && !value.agent : undefined} onClick={() => onChange(null)}>{t('plan.assign_default', { agent: usual?.name ?? '' })}</MenuItem>
      <MenuTitle>{t('plan.assign_agents')}</MenuTitle>
      {agents && offered(agents, value?.agent?.agent).map((agent) => (
        <MenuItem key={agent.id} lead={<AgentGlyph agent={agent.id} name={agent.name} size={16} />} checked={value ? value.agent?.agent === agent.id : undefined} onClick={() => onChange({ agent: startChoice(agent) })}>{agent.name}</MenuItem>
      ))}
      {crews.length > 0 && <MenuTitle>{t('plan.assign_crews')}</MenuTitle>}
      {crews.map((crew) => <MenuItem key={crew.id} lead={crew.badge && <CrewGlyph badge={crew.badge} size={16} />} hint={crewText(crew)} checked={value ? value.crew === crew.id : undefined} onClick={() => onChange({ crew: crew.id })}>{crew.name}</MenuItem>)}
    </Menu>
  )
}
