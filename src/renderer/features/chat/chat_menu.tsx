import type { AgentKind } from '../../../core/providers'
import type { RunInfo } from '../../../core/orchestrator'
import { CHAT_TEXT, DEFAULT_PREFS } from '../../../shared/prefs'
import { canSwitchNow, type SessionKey } from '../../../shared/session'
import { MenuItem, MenuLine, MenuTitle, SubMenu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { setPrefs, usePrefs } from '../../lib/prefs'
import { agentOf, useAgents } from '../agents/agents'
import { accountName, AccountItems } from './accounts'

const WIDTHS = ['narrow', 'normal', 'wide', 'full'] as const
const DEFAULT_LOOK = DEFAULT_PREFS.chat

/** What a chat's menu has besides what every task has: who goes on with it, and how it looks. */
export function ChatMenu({ session, run, account }: { session: SessionKey; run: RunInfo; account: string | null }) {
  const agents = useAgents()
  const look = usePrefs((prefs) => prefs.chat)
  const accounts = agentOf(agents, run.agent)?.accounts ?? []
  const others = agents?.agents.filter((agent) => agent.installed && agent.available && !agent.off) ?? []
  const setLook = (chat: Partial<typeof look>): void => void setPrefs({ chat })
  const handOff = async (agent: AgentKind, name: string): Promise<void> => {
    const made = await attempt(() => api.sessions.handoff(session, agent))
    if (!made) return
    goTo({ place: 'task', run: made }, session.root)
    toast({ title: t('handoff.started', { agent: name }), tone: 'ok' })
  }
  return (
    <>
      {others.length > 0 && (
        <SubMenu icon="arrow-right-left" label={t('handoff.menu')}>
          <MenuTitle>{t('handoff.hint')}</MenuTitle>
          {others.map(({ id, name }) => <MenuItem key={id} lead={<AgentGlyph agent={id} size={15} />} onClick={() => void handOff(id, name)}>{name}</MenuItem>)}
        </SubMenu>
      )}
      {run.can.switch && !run.connected && <MenuItem icon="plug" disabled={!canSwitchNow(run)} onClick={() => void attempt(() => api.sessions.switchWay(session, false))}>{t('link.to_connected')}</MenuItem>}
      {accounts.length > 1 && <SubMenu icon="user" label={t('chat.account', { account: accountName(accounts.find(({ id }) => id === account) ?? accounts[0]!) })}><AccountItems session={session} accounts={accounts} current={account} /></SubMenu>}
      <SubMenu icon="type" label={t('chat.look')}>
        <MenuTitle>{t('chat.text_size')} · {look.text_size}</MenuTitle>
        <MenuItem icon="plus" keepOpen disabled={look.text_size >= CHAT_TEXT.most} onClick={() => setLook({ text_size: look.text_size + 1 })}>{t('chat.larger')}</MenuItem>
        <MenuItem icon="minus" keepOpen disabled={look.text_size <= CHAT_TEXT.least} onClick={() => setLook({ text_size: look.text_size - 1 })}>{t('chat.smaller')}</MenuItem>
        <MenuLine />
        <MenuTitle>{t('chat.width')}</MenuTitle>
        {WIDTHS.map((width) => <MenuItem key={width} keepOpen checked={width === look.width} onClick={() => setLook({ width })}>{t(`chat.width_${width}`)}</MenuItem>)}
        <MenuLine />
        <MenuItem icon="rotate-ccw" keepOpen disabled={look.text_size === DEFAULT_LOOK.text_size && look.width === DEFAULT_LOOK.width} onClick={() => setLook(DEFAULT_LOOK)}>{t('chat.look_reset')}</MenuItem>
      </SubMenu>
      <MenuLine />
    </>
  )
}
