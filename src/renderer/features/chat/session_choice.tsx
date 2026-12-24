import { type ReactNode, useState } from 'react'
import type { Effort, Permission } from '../../../core/providers'
import type { RunInfo } from '../../../core/orchestrator'
import { type AgentInfo, effortsOf } from '../../../shared/agents'
import type { SessionKey } from '../../../shared/session'
import { Icon } from '../../kit/icon'
import { FILTER_FROM, Menu, MenuFilter, MenuItem, MenuLine, MenuTitle, SubMenu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { agentOf, choiceText, effortChoiceText, effortText, modelText, permissionHint, PERMISSION_ICONS, PERMISSIONS, permissionText, useAgents } from '../agents/agents'
import { TeamPicker } from '../teams/team_picker'
import styles from './composer.module.css'

/** Which model thinks how hard in this session, what it may do without asking, and whom it divides work among. A change holds at once where the agent can, else from its next start. */
export function SessionChoice({ session, run }: { session: SessionKey; run: RunInfo }) {
  const agent = agentOf(useAgents(), run.agent)
  const applied = async (change: () => Promise<'live' | 'next_resume'>): Promise<void> => {
    if ((await attempt(change)) === 'next_resume') toast({ title: t('chat.from_next_resume') })
  }
  const efforts = agent ? effortsOf(agent, run.model) : []
  return (
    <>
      <Menu side="top" onOpenChange={(open) => open && void api.agents.listModels(run.agent, 'picker').catch(() => {})} trigger={<button type="button" className={styles.pick} aria-label={t('chat.model')}><AgentGlyph agent={run.agent} name={agent?.name} size={14} /><span className="cut">{choiceText(agent, run)}</span><Icon name="chevron-down" size={12} /></button>}>
        <Models agent={agent} value={run.model} onPick={(model) => void applied(() => api.sessions.setModel(session, model))}>
          {efforts.length > 0 && (
            <SubMenu icon="gauge" label={`${t('chat.effort')}: ${agent ? effortChoiceText(agent, run.model, run.effort) : effortText(run.effort)}`}>
              {efforts.map((effort: Effort) => <MenuItem key={effort} checked={effort === run.effort} onClick={() => void applied(() => api.sessions.setEffort(session, effort))}>{agent && effortChoiceText(agent, run.model, effort)}</MenuItem>)}
            </SubMenu>
          )}
          {efforts.length > 0 && <MenuLine />}
          <MenuTitle>{agent?.name}</MenuTitle>
        </Models>
        {agent?.listing && <MenuItem icon="refresh-cw" disabled>{t('models.refreshing')}</MenuItem>}
      </Menu>
      <Menu side="top" trigger={<button type="button" className={styles.pick} aria-label={t('chat.access')} data-tone={run.permission === 'full' ? 'careful' : undefined}><Icon name={PERMISSION_ICONS[run.permission]} size={13} /><span className="cut">{permissionText(run.permission)}</span><Icon name="chevron-down" size={12} /></button>}>
        {PERMISSIONS.map((permission: Permission) => <MenuItem key={permission} icon={PERMISSION_ICONS[permission]} hint={permissionHint(agent, permission)} checked={permission === run.permission} onClick={() => void applied(() => api.sessions.setAccess(session, permission))}>{permissionText(permission)}</MenuItem>)}
      </Menu>
      {run.parent === null && <TeamPicker quiet side="top" className={styles.pick} value={run.team} onChange={(team) => void attempt(() => api.sessions.setTeam(session, team))} />}
    </>
  )
}

/** How many models are drawn at once; some agents know more than a thousand. */
const DRAWN = 100

/** The agent's models under `children`; a long list has a field that also takes the name of one that is not on it. */
function Models({ agent, value, onPick, children }: { agent: AgentInfo | undefined; value: string; onPick: (model: string) => void; children: ReactNode }) {
  const [query, setQuery] = useState('')
  const wanted = query.trim()
  const words = wanted.toLocaleLowerCase().split(/\s+/)
  const known = (agent?.models ?? []).map(({ id, label }) => ({ id, label }))
  // The one in use stays to be seen when the agent does not list it any more.
  const all = [{ id: 'default', label: modelText(agent, 'default') }, ...(value === 'default' || known.some(({ id }) => id === value) ? [] : [{ id: value, label: value }]), ...known]
  const found = wanted ? all.filter(({ id, label }) => words.every((word) => `${label} ${id}`.toLocaleLowerCase().includes(word))) : all
  const isNew = wanted !== '' && !/\s/.test(wanted) && !all.some(({ id }) => id === wanted)
  return (
    <>
      {all.length > FILTER_FROM && <MenuFilter name={t('chat.find_model')} placeholder={t('chat.find_model')} value={query} onChange={setQuery} />}
      {!wanted && children}
      {found.slice(0, DRAWN).map(({ id, label }) => <MenuItem key={id} checked={id === value} onClick={() => onPick(id)}>{label}</MenuItem>)}
      {found.length > DRAWN && <MenuItem disabled>{t('chat.more_models', { n: found.length - DRAWN })}</MenuItem>}
      {isNew && agent && <MenuItem icon="corner-down-right" onClick={() => onPick(wanted)}>{t('picker.use_model', { model: wanted, agent: agent.name })}</MenuItem>}
    </>
  )
}
