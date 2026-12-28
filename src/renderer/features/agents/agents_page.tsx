import { useState } from 'react'
import type { AgentKind } from '../../../core/providers'
import type { AgentChoice, AgentInfo, AgentList } from '../../../shared/agents'
import { Button, IconButton } from '../../kit/button'
import { Confirm } from '../../kit/dialog'
import { Menu, MenuItem } from '../../kit/menu'
import { Setting, SettingGroup, SwitchSetting } from '../../kit/setting'
import { AgentGlyph } from '../../kit/status'
import { Note, Tag } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { choiceText, signInText, startChoice, useAgents } from './agents'
import { AgentPicker } from './picker'
import { Install } from './run_dialog'
import styles from './agents_page.module.css'

/** How many of the agents that are not installed are listed before the user asks for all. */
const SUGGESTED = 5

/** Every agent: the one new work starts with, those on this computer, and those that can be installed. */
export function AgentsPage({ onOpen, onAdd }: { onOpen: (agent: AgentKind) => void; onAdd: () => void }) {
  const list = useAgents()
  const [checking, setChecking] = useState(false)
  if (!list) return null
  const found = list.agents.some(({ installed }) => installed)
  // One whose command was changed to something that is not there stays: its settings are the way back.
  const here = list.agents.filter(({ installed, lost_command }) => installed || lost_command !== null)
  const others = list.agents.filter((agent) => agent.installed === false && !here.includes(agent))
  const check = async (): Promise<void> => {
    setChecking(true)
    await attempt(() => api.agents.checkAgain())
    setChecking(false)
  }
  return (
    <>
      {found && <NewWork list={list} />}
      <SettingGroup title={t('agents.here')} action={<><Button small kind="ghost" icon="refresh-cw" disabled={checking} onClick={check}>{t(checking ? 'login.checking' : 'agents.check_again')}</Button><Button small icon="plus" onClick={onAdd}>{t('agents.add')}…</Button></>}>
        {here.map((agent) => <Here key={agent.id} agent={agent} isDefault={agent.id === list.default_agent} onOpen={() => onOpen(agent.id)} />)}
      </SettingGroup>
      {!found && others.length > 0 && <Note>{t('agents.none_here')}</Note>}
      {others.length > 0 && <Others agents={others} onOpen={onOpen} />}
    </>
  )
}

function NewWork({ list }: { list: AgentList }) {
  const [asking, setAsking] = useState(false)
  const agent = list.agents.find(({ id }) => id === list.default_agent)!
  // Only what was changed: the next pick can come before this one is back.
  const change = ({ agent: kind, model, effort, permission }: AgentChoice): void => void attempt(async () => {
    const other = kind !== agent.id
    const { defaults } = list.agents.find(({ id }) => id === kind)!
    // Another agent keeps its own permission: nobody chose this one for it.
    const next = { model, effort, ...(!other && { permission }) }
    const changed = Object.fromEntries(Object.entries(next).filter(([name, value]) => value !== defaults[name as keyof typeof next]))
    if (Object.keys(changed).length > 0) await api.agents.change(kind, { defaults: changed })
    if (other) await api.agents.setDefault(kind)
  })
  return (
    <SettingGroup>
      <Setting name="settings.default_agent" hint={t('agents.default_hint')}><div className={styles.pick}><AgentPicker value={startChoice(agent)} onChange={change} /></div></Setting>
      <SwitchSetting name="accounts.auto_switch" hint={t('accounts.auto_switch_detail')} on={list.auto_switch} onChange={(on) => (on ? setAsking(true) : void attempt(() => api.agents.setAutoSwitch(false)))} />
      <Setting name="recipe.title" hint={t('recipe.hint')}><Button small onClick={() => openOverlay('recipes')}>{t('recipe.edit')}</Button></Setting>
      {asking && <Confirm title={t('accounts.auto_switch_ask')} text={t('accounts.auto_switch_text')} action={t('accounts.turn_on')} onConfirm={() => api.agents.setAutoSwitch(true)} onClose={() => setAsking(false)} />}
    </SettingGroup>
  )
}

function Here({ agent, isDefault, onOpen }: { agent: AgentInfo; isDefault: boolean; onOpen: () => void }) {
  const account = agent.accounts.find(({ active }) => active)
  const lost = agent.lost_command
  const signedOut = lost === null && account?.status?.state === 'signed_out'
  const hint = lost !== null ? t('agents.lost_hint') : [signInText(account, agent.name), ...(account?.limit_until ? [t('accounts.on_limit', { time: account.limit_until })] : []), choiceText(agent, agent.defaults)].join(' · ')
  return (
    <Setting name={`agent.${agent.id}`} label={agent.name} lead={<AgentGlyph agent={agent.id} name={agent.name} size={20} />} hint={signedOut ? undefined : hint} onOpen={onOpen}>
      {lost !== null && <Tag tone="err">{t('agents.lost', { command: lost })}</Tag>}
      {signedOut && <Tag tone="err">{t('login.signed_out')}</Tag>}
      {agent.off && <Tag>{t('agents.off')}</Tag>}
      {isDefault && <Tag>{t('picker.default')}</Tag>}
    </Setting>
  )
}

function Others({ agents, onOpen }: { agents: AgentInfo[]; onOpen: (agent: AgentKind) => void }) {
  const [all, setAll] = useState(false)
  return (
    <SettingGroup title={t('agents.others')} hint={t('agents.others_hint')}>
      {(all ? agents : agents.slice(0, SUGGESTED)).map((agent) => (
        <Setting key={agent.id} name={`agent.${agent.id}`} label={agent.name} lead={<AgentGlyph agent={agent.id} name={agent.name} size={20} />}><InstallButton agent={agent} onOpen={onOpen} /></Setting>
      ))}
      {!all && agents.length > SUGGESTED && <button type="button" className={styles.all} onClick={() => setAll(true)}>{t('settings.show_all_agents', { n: agents.length })}</button>}
    </SettingGroup>
  )
}

/** What there is to do about an agent that is not here: run its installer, read how, or say where it is. */
export function InstallButton({ agent, onOpen }: { agent: AgentInfo; onOpen?: (agent: AgentKind) => void }) {
  const { available, install, homepage } = agent
  const [installing, setInstalling] = useState(false)
  const openSite = (): void => void attempt(() => api.app.openLink(homepage))
  if (!available) return <Tag>{t('agents.unavailable_os')}</Tag>
  return (
    <>
      {install ? <Button small onClick={() => setInstalling(true)}>{t('agents.install')}…</Button> : <Button small icon="external-link" onClick={openSite}>{t('agents.homepage')}</Button>}
      {onOpen && (
        <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('accounts.more', { account: agent.name })} />}>
          <MenuItem icon="folder-search" hint={t('agents.locate_hint')} onClick={() => onOpen(agent.id)}>{t('agents.locate')}</MenuItem>
          {install && <MenuItem icon="external-link" onClick={openSite}>{t('agents.homepage')}</MenuItem>}
        </Menu>
      )}
      {installing && install && <Install agent={agent.id} command={install} onClose={() => setInstalling(false)} />}
    </>
  )
}
