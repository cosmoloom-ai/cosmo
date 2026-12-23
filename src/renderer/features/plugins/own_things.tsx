import { SettingGroup, SwitchSetting } from '../../kit/setting'
import { AgentGlyph } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useAgents } from '../agents/agents'

/** What the user gave an agent itself, outside of Cosmo. It goes along with every session, and is often more than all that Cosmo adds. */
export function OwnThings() {
  const agents = useAgents()?.agents.filter(({ installed, off, own }) => installed && !off && (own.skills !== null || own.servers !== null)) ?? []
  if (agents.length === 0) return null
  return (
    <SettingGroup name="skills.own_things" hint={t('skills.own_things_hint')}>
      {agents.flatMap(({ id, name, own }) => [
        own.skills !== null && <SwitchSetting key={`${id} skills`} lead={<AgentGlyph agent={id} size={16} />} label={t('skills.own_skills', { agent: name })} hint={t('skills.own_skills_hint')} on={own.skills} onChange={(own_skills) => void attempt(() => api.agents.change(id, { own_skills }))} />,
        own.servers !== null && <SwitchSetting key={`${id} servers`} lead={<AgentGlyph agent={id} size={16} />} label={t('skills.own_servers', { agent: name })} hint={t('skills.own_servers_hint')} on={own.servers} onChange={(own_servers) => void attempt(() => api.agents.change(id, { own_servers }))} />
      ])}
    </SettingGroup>
  )
}
