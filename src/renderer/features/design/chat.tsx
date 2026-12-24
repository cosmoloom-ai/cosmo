import { useState } from 'react'
import type { AgentInfo } from '../../../shared/agents'
import { flat, type Work } from '../../../shared/work'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, MenuTitle } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { toast } from '../../kit/toasts'
import { agentName } from '../../lib/agent_names'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { goTo, openOverlay } from '../../lib/nav'
import { currentPrefs } from '../../lib/prefs'
import { agentOf, startChoice, useAgents } from '../agents/agents'
import { titleOf } from '../launcher/order'
import styles from './chat.module.css'

/** Opens the New task window with a request about what is on screen; the user finishes it and chooses who does it. */
export const askAgent = (prefill: string): void => openOverlay('launcher', { prefill, stay: true })

/** The chat each project asked last from these pages: the next request goes on there, where the agent knows the subject. */
const lastAsked = new Map<string, string>()

/** Where a request about a diagram or a screen goes: a chat that runs, or a new one with the usual agent. */
export interface Chat {
  root: string
  /** null: a new one. */
  to: Work | null
  running: readonly Work[]
  usual: AgentInfo | undefined
  choose(id: string | null): void
  /** Sends it and returns the chat it went to. `title`: what a new one is called. */
  send(words: string, title: string): Promise<string>
}

export function useChat(root: string): Chat {
  const work = useLive(live.sessions.work, 'all')
  const list = useAgents()
  const [chosen, setChosen] = useState(() => lastAsked.get(root) ?? null)
  const running = flat(work ?? []).filter((one) => one.root === root && one.live)
  const to = running.find(({ id }) => id === chosen) ?? null
  const usual = agentOf(list, list?.default_agent ?? '')
  const choose = (id: string | null): void => {
    setChosen(id)
    if (id) lastAsked.set(root, id)
    else lastAsked.delete(root)
  }
  const send = async (words: string, title: string): Promise<string> => {
    if (to) return api.sessions.send({ root, id: to.id }, words, false).then(() => to.id)
    if (!usual) throw new Error(t('task.no_agents'))
    const { access } = currentPrefs()
    const id = await api.launch.ask(root, titleOf(title), words, { ...startChoice(usual), permission: access === 'inherit' ? 'auto' : access })
    choose(id)
    return id
  }
  return { root, to, running, usual, choose, send }
}

export const showChat = (root: string, id: string): void => goTo({ place: 'task', run: id }, root)

/** Tells where a request went; the page stays. */
export const tellSent = (root: string, id: string, title: string): void =>
  void toast({ title: t('design.sent_to', { name: title }), tone: 'ok', actions: [{ label: t('design.show_chat'), run: () => showChat(root, id) }] })

/** Chooses the chat. */
export function ChatPicker({ chat: { to, running, usual, choose } }: { chat: Chat }) {
  const agent = to?.agent ?? usual?.id
  return (
    <Menu align="end" side="top" trigger={
      <button type="button" className={styles.to} aria-label={t('design.ask_to')} data-testid="ask-to">
        {agent ? <AgentGlyph agent={agent} name={agentName(agent)} size={14} /> : <Icon name="square-pen" size={14} />}
        <span className="cut">{to?.title ?? t('design.new_chat')}</span>
        <Icon name="chevron-down" size={12} />
      </button>
    }>
      <MenuItem icon="square-pen" checked={!to} hint={usual && t('design.new_chat_hint', { agent: usual.name })} onClick={() => choose(null)}>{t('design.new_chat')}</MenuItem>
      {running.length > 0 && <><MenuLine /><MenuTitle>{t('design.running_chats')}</MenuTitle></>}
      {running.map((one) => <MenuItem key={one.id} lead={<AgentGlyph agent={one.agent} name={agentName(one.agent)} size={15} />} checked={to?.id === one.id} onClick={() => choose(one.id)}>{one.title}</MenuItem>)}
    </Menu>
  )
}
