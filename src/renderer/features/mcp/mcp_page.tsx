import { useState } from 'react'
import type { FoundServer, McpInfo, McpList } from '../../../shared/mcp'
import { Button, IconButton } from '../../kit/button'
import { Confirm } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Setting, SettingGroup, SwitchSetting } from '../../kit/setting'
import { Cut, Tag } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { setApp, useAppSettings } from '../settings/values'
import styles from './mcp.module.css'

/** Everything that is set up: Cosmo's list, and what the agents and the project have on their own. */
export function McpPage({ root, onOpen, onAdd }: { root: string | null; onOpen: (id: string) => void; onAdd: () => void }) {
  const list = useLive(live.mcp.list, 'all')
  const found = useLive(live.mcp.found, root ?? '')
  const app = useAppSettings()
  if (!list || !app) return null
  return (
    <>
      <SettingGroup><SwitchSetting name="mcp.cosmo_server" hint={t('mcp.cosmo_server_hint')} on={app.cosmo_mcp_server} onChange={(on) => setApp({ cosmo_mcp_server: on })} /></SettingGroup>
      <SettingGroup title={t('mcp.yours')} hint={t('mcp.yours_hint', { agents: list.agents.map(({ name }) => name).join(', ') })} action={<Button small icon="plus" onClick={onAdd}>{t('mcp.add_server')}…</Button>}>
        {list.servers.map((server) => <Setting key={server.id} lead={<Icon name={server.http ? 'globe' : 'square-terminal'} />} label={server.title} hint={<Cut>{server.line}</Cut>} onOpen={() => onOpen(server.id)}><Where server={server} agents={list.agents} /></Setting>)}
        {list.servers.length === 0 && <Setting label={<span className="dim">{t('mcp.none')}</span>} />}
      </SettingGroup>
      {found && found.agents.length > 0 && (
        <SettingGroup title={t('mcp.in_agents')} hint={t('mcp.in_agents_hint')} action={<IconButton icon="refresh-cw" tip={t('mcp.look_again')} onClick={() => attempt(() => api.mcp.lookAgain())} />}>
          {found.agents.map((server) => <Found key={server.key} server={server} />)}
        </SettingGroup>
      )}
      {found && found.project.length > 0 && (
        <SettingGroup title={t('mcp.from_repo')} hint={t('mcp.from_repo_hint')}>
          {found.project.map((server) => <Setting key={server.key} label={server.title} hint={<Cut>{server.line}</Cut>}><span className={styles.where}>{server.agents.join(', ')}</span></Setting>)}
        </SettingGroup>
      )}
    </>
  )
}

/** Who does not get it, or what is wrong with it; nothing when all is as usual. */
function Where({ server, agents }: { server: McpInfo; agents: McpList['agents'] }) {
  if (server.missing) return <Tag tone="err">{t('mcp.command_not_found')}</Tag>
  const [on, off] = [agents.filter(({ key }) => !server.off.includes(key)), agents.filter(({ key }) => server.off.includes(key))]
  const names = (of: McpList['agents']): string => of.map(({ name }) => name).join(', ')
  const here = server.projects.filter((project) => project.on)
  const who = off.length === 0 ? null : on.length === 0 ? t('mcp.no_agents') : off.length < on.length ? t('mcp.not_for', { agents: names(off) }) : names(on)
  const where = here.length === server.projects.length && server.later ? null : server.later ? t('mcp.not_everywhere') : here.length ? here.map(({ name }) => name).join(', ') : t('mcp.nowhere')
  const says = [who, where].filter(Boolean).join(' · ')
  return says && <span className={styles.where}>{says}</span>
}

function Found({ server }: { server: FoundServer }) {
  const { key, title, line, agents, leaves, folders } = server
  const [moving, setMoving] = useState(false)
  const copy = (): Promise<unknown> => attempt(async () => {
    await api.mcp.copyFound(key)
    toast({ title: t('mcp.copied', { name: title }), tone: 'ok' })
  })
  const move = async (): Promise<void> => {
    await api.mcp.moveFound(key)
    toast({ title: t('mcp.moved', { name: title }), tone: 'ok' })
  }
  return (
    <Setting label={title} hint={<><Cut>{line}</Cut><div>{t(folders.length ? 'mcp.in_files_only' : 'mcp.in_files', { agents: agents.join(', '), folders: folders.join(', ') })}</div></>}>
      <Button small kind="ghost" onClick={copy}>{t('mcp.copy')}</Button>
      {leaves.length > 0 && <Button small onClick={() => setMoving(true)}>{t('mcp.move')}…</Button>}
      {moving && <Confirm title={t('mcp.move_ask', { name: title })} text={t('mcp.move_text', { agents: leaves.join(', ') })} action={t('mcp.move')} onConfirm={move} onClose={() => setMoving(false)} />}
    </Setting>
  )
}
