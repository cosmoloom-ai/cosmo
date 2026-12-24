import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { type AgentChoice, type AgentInfo, modelOf } from '../../../shared/agents'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { Cut, Empty } from '../../kit/text'
import { t } from '../../lib/i18n'
import { openOverlay } from '../../lib/nav'
import { choiceText, effortText, modelText } from '../agents/agents'
import { AgentPicker } from '../agents/picker'
import styles from './launcher.module.css'
import { cardsOf, withAgent } from './order'

interface WhoProps {
  agents: AgentInfo[]
  /** The ids of those chosen. */
  value: readonly string[]
  onChange: (who: readonly string[]) => void
  /** How an agent works when it is chosen. */
  choiceOf: (agent: AgentInfo) => AgentChoice
  onChoice: (of: string, choice: AgentChoice) => void
}

const ROOM = 6

/** The agents to give the task to. A click takes one; the mark at the end of a card adds an agent beside the others. */
export function WhoWorks({ agents, value, onChange, choiceOf, onChoice }: WhoProps) {
  const isOn = ({ id }: AgentInfo): boolean => value.includes(id)
  const { shown, more } = cardsOf(agents, isOn, ROOM)
  if (agents.length === 0) {
    return <div className={styles.none}><Empty icon="bot" title={t('picker.none')} hint={t('picker.none_hint')}><Button kind="primary" onClick={() => openOverlay('settings', { section: 'agents' })}>{t('picker.set_up')}</Button></Empty></div>
  }
  return (
    <div className={styles.who} role="group" aria-label={t('launch.who')} onKeyDown={walk}>
      {shown.map((agent) => (
        <AgentCard key={agent.id} agent={agent} on={isOn(agent)} several={value.length > 1} choice={choiceOf(agent)} onPick={() => onChange([agent.id])} onAdd={() => onChange(withAgent(value, agent.id))} onChoice={(choice) => onChoice(agent.id, choice)} />
      ))}
      {more.length > 0 && (
        <Menu align="end" trigger={<button type="button" className={styles.more} data-card><Icon name="ellipsis" size={16} />{t('launch.more', { n: more.length })}</button>}>
          {more.map((agent) => <MenuItem key={agent.id} lead={<AgentGlyph agent={agent.id} name={agent.name} />} hint={choiceText(agent, choiceOf(agent))} onClick={() => onChange([agent.id])}>{agent.name}</MenuItem>)}
          <MenuLine />
          <MenuItem icon="plus" onClick={() => openOverlay('settings', { section: 'agents' })}>{t('picker.more_agents')}</MenuItem>
        </Menu>
      )}
    </div>
  )
}

/** The arrows go from card to card. */
function walk(event: KeyboardEvent<HTMLElement>): void {
  const by = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }[event.key]
  const at = (event.target as HTMLElement).closest('[data-card]')
  if (!by || !at) return
  const cards = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-card]')]
  const next = cards[cards.indexOf(at as HTMLElement) + by]
  if (!next) return
  event.preventDefault()
  next.focus()
}

const Text = ({ name, children }: { name: string; children: ReactNode }) => <span className={styles.cardText}><b className="cut">{name}</b>{children}</span>

/** What it runs on; that it is the usual model takes too much room here. */
const short = (agent: AgentInfo, { model, effort }: AgentChoice): string =>
  [modelOf(agent, model)?.label ?? modelText(agent, model), ...(effort === 'default' ? [] : [effortText(effort)])].join(' · ')

interface AgentCardProps {
  agent: AgentInfo
  on: boolean
  several: boolean
  choice: AgentChoice
  onPick: () => void
  onAdd: () => void
  onChoice: (choice: AgentChoice) => void
}

function AgentCard({ agent, on, several, choice, onPick, onAdd, onChoice }: AgentCardProps) {
  const says = short(agent, choice)
  const alone = on && !several
  const pick = (event: MouseEvent): void => (event.shiftKey || event.metaKey || event.ctrlKey ? onAdd() : onPick())
  return (
    <div className={styles.card} data-on={on || undefined}>
      <button type="button" className={styles.pick} data-card aria-pressed={on} aria-label={`${agent.name}, ${says}`} onClick={pick} />
      <AgentGlyph agent={agent.id} name={agent.name} size={20} />
      <Text name={agent.name}>
        {on
          ? <AgentPicker value={choice} onChange={onChoice} trigger={<button type="button" className={styles.model} data-testid="launch-model" aria-label={t('picker.title', { agent: agent.name, choice: says })}><Cut>{says}</Cut><Icon name="chevron-down" size={12} /></button>} />
          : <small className="cut">{says}</small>}
      </Text>
      {alone ? <span className={styles.mark}><Icon name="check" size={14} /></span> : (
        <button type="button" className={styles.mark} data-add={!on || undefined} aria-label={t(on ? 'launch.without' : 'launch.with', { agent: agent.name })} data-tip={t(on ? 'launch.without' : 'launch.with', { agent: agent.name })} onClick={onAdd}><Icon name={on ? 'check' : 'plus'} size={14} /></button>
      )}
    </div>
  )
}
