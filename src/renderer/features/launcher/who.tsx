import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import type { Crew } from '../../../core/crew'
import { type AgentChoice, type AgentInfo, modelOf } from '../../../shared/agents'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine, MenuTitle } from '../../kit/menu'
import { AgentGlyph, CrewGlyph } from '../../kit/status'
import { Cut, Empty } from '../../kit/text'
import { t } from '../../lib/i18n'
import { openOverlay } from '../../lib/nav'
import { choiceText, effortText, modelText } from '../agents/agents'
import { AgentPicker } from '../agents/picker'
import { crewText } from '../crews/crews'
import styles from './launcher.module.css'
import { cardsOf, type Who as Chosen, withAgent } from './order'

interface WhoProps {
  agents: AgentInfo[]
  crews: Crew[]
  value: Chosen
  onChange: (who: Chosen) => void
  /** How an agent works when it is chosen. */
  choiceOf: (agent: AgentInfo) => AgentChoice
  onChoice: (of: string, choice: AgentChoice) => void
}

const ROOM = 6
type Card = { id: string; agent: AgentInfo; crew?: undefined } | { id: string; crew: Crew; agent?: undefined }

/** The agents and crews to give the task to. A click takes one; the mark at the end of a card adds an agent beside the others. */
export function WhoWorks({ agents, crews, value, onChange, choiceOf, onChoice }: WhoProps) {
  const isOn = ({ id, crew }: Card): boolean => (crew ? value.crew === id : value.agents.includes(id))
  const { shown, more } = cardsOf<Card>([...agents.map((agent) => ({ id: agent.id, agent })), ...crews.map((crew) => ({ id: crew.id, crew }))], isOn, ROOM)
  if (agents.length === 0) {
    return <div className={styles.none}><Empty icon="bot" title={t('picker.none')} hint={t('picker.none_hint')}><Button kind="primary" onClick={() => openOverlay('settings', { section: 'agents' })}>{t('picker.set_up')}</Button></Empty></div>
  }
  return (
    <div className={styles.who} role="group" aria-label={t('launch.who')} onKeyDown={walk}>
      {shown.map((card) => card.crew
        ? <CrewCard key={card.id} crew={card.crew} on={isOn(card)} onPick={() => onChange({ agents: [], crew: card.id })} />
        : <AgentCard key={card.id} agent={card.agent} on={isOn(card)} several={value.agents.length > 1} choice={choiceOf(card.agent)} onPick={() => onChange({ agents: [card.id], crew: null })} onAdd={() => onChange(withAgent(value, card.id))} onChoice={(choice) => onChoice(card.id, choice)} />)}
      {more.length > 0 && (
        <Menu align="end" trigger={<button type="button" className={styles.more} data-card><Icon name="ellipsis" size={16} />{t('launch.more', { n: more.length })}</button>}>
          {more.some(({ agent }) => agent) && <MenuTitle>{t('task.agents')}</MenuTitle>}
          {more.map(({ id, agent }) => agent && <MenuItem key={id} lead={<AgentGlyph agent={id} name={agent.name} />} hint={choiceText(agent, choiceOf(agent))} onClick={() => onChange({ agents: [id], crew: null })}>{agent.name}</MenuItem>)}
          {more.some(({ crew }) => crew) && <MenuTitle>{t('task.crews')}</MenuTitle>}
          {more.map(({ id, crew }) => crew && <MenuItem key={id} lead={<CrewGlyph badge={crew.badge!} />} hint={crewText(crew)} onClick={() => onChange({ agents: [], crew: id })}>{crew.name}</MenuItem>)}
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

const CrewCard = ({ crew, on, onPick }: { crew: Crew; on: boolean; onPick: () => void }) => (
  <div className={styles.card} data-on={on || undefined}>
    <button type="button" className={styles.pick} data-card aria-pressed={on} aria-label={`${crew.name}, ${crewText(crew)}`} onClick={onPick} />
    <CrewGlyph badge={crew.badge!} size={20} />
    <Text name={crew.name}><small className="cut">{crewText(crew)}</small></Text>
    {on && <span className={styles.mark}><Icon name="check" size={14} /></span>}
  </div>
)
