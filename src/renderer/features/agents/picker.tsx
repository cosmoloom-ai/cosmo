import { type KeyboardEvent, type ReactElement, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentKind, Permission } from '../../../core/providers'
import { type AgentChoice, type AgentInfo, type AgentList, effortsOf } from '../../../shared/agents'
import { Button, IconButton } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { cx } from '../../kit/cx'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { VirtualList } from '../../kit/list'
import { Menu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { Cut, Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { agentOf, choiceText, effortChoiceText, modelText, offered, permissionHint, PERMISSIONS, permissionText, startChoice, useAgents, withModel } from './agents'
import styles from './picker.module.css'

interface PickerProps {
  value: AgentChoice
  onChange: (choice: AgentChoice) => void
  /** What opens it; without one, a field that shows the choice. */
  trigger?: ReactElement<{ popoverTarget?: string }>
  /** For someone who may work like another: that choice, before the agents. What it may do is not chosen here then. */
  like?: { on: boolean; label: string; hint: string; onPick: () => void }
}

/** Chooses who works and how: agent, model, effort, permission and account, in one small window. Every pick counts at once. */
export function AgentPicker({ value, onChange, trigger, like }: PickerProps) {
  const list = useAgents()
  const agent = agentOf(list, value.agent)
  const says = agent && [choiceText(agent, value), ...(like ? [] : [permissionText(value.permission)])].join(' · ')
  return (
    <Menu
      role="dialog" className={styles.picker}
      trigger={trigger ?? (
        <button type="button" className={styles.trigger} data-testid="agent-picker" aria-label={like?.on ? like.label : t('picker.title', { agent: agent?.name ?? value.agent, choice: says ?? '' })}>
          {like?.on ? <><Icon name="user" size={16} /><span className={cx(styles.name, 'cut')}>{like.label}</span><span className="grow" /></> : (
            <>
              <AgentGlyph agent={value.agent} name={agent?.name} />
              <span className={cx(styles.name, 'cut')}>{agent?.name ?? value.agent}</span>
              <span className={cx(styles.says, 'cut')}>{says}</span>
            </>
          )}
          <Icon name="chevron-down" size={12} />
        </button>
      )}
    >
      {list && <Panel list={list} value={value} onChange={onChange} like={like} />}
    </Menu>
  )
}

/** Up and down walk through a column, left and right change it, and a letter goes to the search. */
function walk(event: KeyboardEvent<HTMLElement>): void {
  const panel = event.currentTarget
  const at = document.activeElement as HTMLElement
  const searching = at.tagName === 'INPUT'
  const column = at.closest<HTMLElement>('[data-column]')
  const rows = (of: Element | null | undefined): HTMLElement[] => [...(of?.querySelectorAll<HTMLElement>('[data-row]') ?? [])]
  const chosen = (of: Element | null | undefined): HTMLElement | undefined => of?.querySelector<HTMLElement>('[data-row][aria-checked="true"]') ?? rows(of)[0]
  const go = (to: HTMLElement | undefined): void => {
    if (!to) return
    event.preventDefault()
    to.focus()
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (searching) return event.key === 'ArrowDown' ? go(chosen(panel.querySelector('[data-column]'))) : undefined
    if (!column) return
    const next = rows(column)[rows(column).indexOf(at) + (event.key === 'ArrowDown' ? 1 : -1)]
    return go(next ?? (event.key === 'ArrowUp' ? panel.querySelector<HTMLElement>('input')! : undefined))
  }
  if (searching) return
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    const other = [...panel.querySelectorAll('[data-column]')][event.key === 'ArrowRight' ? 1 : 0]
    if (column && other !== column) go(chosen(other))
  } else if (event.key.length === 1 && event.key !== ' ' && !event.metaKey && !event.ctrlKey && !event.altKey) panel.querySelector<HTMLElement>('input')?.focus()
}

type PanelProps = Required<Pick<PickerProps, 'value' | 'onChange'>> & Pick<PickerProps, 'like'> & { list: AgentList }

function Panel({ list, value, onChange, like }: PanelProps) {
  const [query, setQuery] = useState('')
  const wanted = useDeferredValue(query.trim())
  const field = useRef<HTMLInputElement>(null)
  const take = (choice: AgentChoice): void => {
    onChange(choice)
    setQuery('')
    // The row with the keyboard goes away.
    field.current?.focus()
  }
  const agents = offered(list, value.agent)
  const agent = agentOf(list, value.agent)
  const { agent: kind } = value
  useEffect(() => {
    void api.agents.listModels(kind, 'picker').catch(() => {})
  }, [kind])

  if (!agents.some(({ installed }) => installed)) {
    return <div className={styles.none}><Empty icon="bot" title={t('picker.none')} hint={t('picker.none_hint')}><Button kind="primary" onClick={() => openOverlay('settings', { section: 'agents' })}>{t('picker.set_up')}</Button></Empty></div>
  }
  return (
    <div className={styles.panel} onKeyDown={walk}>
      <div className={styles.search}><Field ref={field} bare icon="search" aria-label={t('picker.search')} placeholder={t('picker.search')} value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} /></div>
      {wanted && agent ? <Found query={wanted} list={list} agent={agent} value={value} onPick={take} /> : (
        <div className={styles.columns}>
          <div className={styles.agents} data-column role="radiogroup" aria-label={t('picker.agent')}>
            {like && <button type="button" role="radio" aria-checked={like.on} data-row tabIndex={like.on ? 0 : -1} className={styles.row} onClick={like.onPick}><Icon name="user" size={16} /><Cut>{like.label}</Cut></button>}
            {agents.map((each) => <AgentRow key={each.id} agent={each} on={!like?.on && each.id === kind} onPick={() => (like?.on || each.id !== kind) && onChange(startChoice(each))} />)}
            <button type="button" data-row className={cx(styles.row, styles.more)} onClick={() => openOverlay('settings', { section: 'agents' })}><Icon name="plus" size={14} />{t('picker.more_agents')}</button>
          </div>
          {like?.on ? <div className={styles.details}><p className={styles.hint}>{like.hint}</p></div> : agent && <Details agent={agent} value={value} onChange={onChange} like={like} />}
        </div>
      )}
    </div>
  )
}

function AgentRow({ agent, on, onPick }: { agent: AgentInfo; on: boolean; onPick: () => void }) {
  const signedOut = agent.accounts.find(({ active }) => active)?.status?.state === 'signed_out'
  return (
    <button type="button" role="radio" aria-checked={on} data-row tabIndex={on ? 0 : -1} className={styles.row} onClick={onPick}>
      <AgentGlyph agent={agent.id} name={agent.name} />
      <Cut>{agent.name}</Cut>
      {(!agent.installed || signedOut) && <span className={styles.warn} data-tip={t(agent.installed ? 'login.signed_out' : 'picker.not_installed')} />}
    </button>
  )
}

function Details({ agent, value, onChange, like }: Omit<PanelProps, 'list'> & { agent: AgentInfo }) {
  const efforts = effortsOf(agent, value.model)
  const signedOut = agent.accounts.find(({ active }) => active)?.status?.state === 'signed_out'
  return (
    <div className={styles.details}>
      {signedOut && <p className={styles.notice}>{t('picker.signed_out', { agent: agent.name })}<Button small onClick={() => openOverlay('settings', { section: 'agents', row: `agent.${agent.id}` })}>{t('login.sign_in')}…</Button></p>}
      <div className={styles.head}>
        <h4>{t('picker.model')}</h4>
        {agent.takes_model && <IconButton size={24} icon="refresh-cw" className={agent.listing ? styles.turning : undefined} disabled={agent.listing} tip={t(agent.listing ? 'models.refreshing' : 'models.refresh')} onClick={() => attempt(() => api.agents.listModels(agent.id, 'forced'))} />}
      </div>
      {agent.takes_model ? <Models agent={agent} value={value.model} onPick={(model) => onChange(withModel(agent, value, model))} /> : <p className={styles.hint}>{t('picker.no_model_flag')}</p>}
      {efforts.length > 0 && (
        <>
          <div className={styles.head}><h4>{t('picker.effort')}</h4></div>
          <Segments className={styles.choice} label={t('picker.effort')} value={value.effort} onChange={(effort) => onChange({ ...value, effort })} items={efforts.map((effort) => ({ value: effort, label: effortChoiceText(agent, value.model, effort) }))} />
        </>
      )}
      {!like && (
        <>
          <div className={styles.head}><h4>{t('picker.permission')}</h4></div>
          <Segments<Permission> className={styles.choice} label={t('picker.permission')} value={value.permission} onChange={(permission) => onChange({ ...value, permission })} items={PERMISSIONS.map((permission) => ({ value: permission, label: permissionText(permission) }))} />
          <p className={styles.hint}>{permissionHint(agent, value.permission)}</p>
        </>
      )}
      {agent.accounts.length > 1 && <Accounts agent={agent} />}
    </div>
  )
}

function Models({ agent, value, onPick }: { agent: AgentInfo; value: string; onPick: (model: string) => void }) {
  const ids = useMemo(() => {
    const listed = agent.models.map(({ id }) => id)
    // The one in use stays to be seen when the agent does not list it any more.
    return ['default', ...(value !== 'default' && !listed.includes(value) ? [value] : []), ...listed]
  }, [agent.models, value])
  return (
    <div className={styles.models} data-column style={{ '--rows': Math.min(ids.length, 7) } as React.CSSProperties}>
      <VirtualList items={ids} keyOf={(id) => id} rowHeight={32} active={ids.indexOf(value)} role="radiogroup" label={t('picker.model')}>
        {(id) => <button type="button" role="radio" aria-checked={id === value} data-row tabIndex={id === value ? 0 : -1} className={styles.row} onClick={() => onPick(id)}><Cut>{modelText(agent, id)}</Cut>{id === value && <Icon name="check" size={13} />}</button>}
      </VirtualList>
    </div>
  )
}

/** Which login new sessions of the agent use, here and everywhere. */
function Accounts({ agent }: { agent: AgentInfo }) {
  const active = agent.accounts.find((account) => account.active)
  return (
    <>
      <div className={styles.head}><h4>{t('picker.account')}</h4></div>
      <Segments
        className={styles.choice} label={t('picker.account')} value={active?.id ?? ''} onChange={(id) => attempt(() => api.agents.useAccount(agent.id, id || null))}
        items={agent.accounts.map(({ id, label, limit_until }) => ({ value: id ?? '', label: label || t('accounts.system_default'), icon: limit_until ? 'hourglass' as const : undefined, tip: limit_until ? t('accounts.on_limit', { time: limit_until }) : undefined }))}
      />
      <p className={styles.hint}>{active?.limit_until ? t('accounts.on_limit', { time: active.limit_until }) : t('picker.account_hint')}</p>
    </>
  )
}

/** Past this many the search has to say more. */
const SHOWN = 60

interface Hit {
  agent: AgentInfo
  model: string | null
}

/** Agents and models by name; agents that are not here lead to where they are installed. */
function Found({ query, list, agent, value, onPick }: { query: string; list: AgentList; agent: AgentInfo; value: AgentChoice; onPick: (choice: AgentChoice) => void }) {
  const hits = useMemo(() => findModels(list, query, value.agent), [list, query, value.agent])
  const pick = ({ agent: found, model }: Hit): void => {
    if (!found.installed) return openOverlay('settings', { section: 'agents', row: `agent.${found.id}` })
    const start = found.id === value.agent ? value : { ...startChoice(found), permission: value.permission }
    onPick(model === null ? start : withModel(found, start, model))
  }
  const custom = agent.takes_model && !/\s/.test(query) && !agent.models.some(({ id }) => id === query)
  return (
    <div className={styles.found} data-column>
      {hits.map((hit) => (
        <button key={`${hit.agent.id} ${hit.model}`} type="button" data-row className={cx(styles.row, !hit.agent.installed && styles.missing)} onClick={() => pick(hit)}>
          <AgentGlyph agent={hit.agent.id} name={hit.agent.name} />
          <Cut>{hit.model === null ? hit.agent.name : modelText(hit.agent, hit.model)}</Cut>
          <span className={styles.says}>{hit.model !== null ? hit.agent.name : hit.agent.installed ? null : t('picker.not_installed')}</span>
        </button>
      ))}
      {custom && <button type="button" data-row className={styles.row} onClick={() => onPick(withModel(agent, value, query))}><Icon name="corner-down-right" size={14} /><Cut>{t('picker.use_model', { model: query, agent: agent.name })}</Cut></button>}
      {hits.length === 0 && !custom && <p className={styles.hint}>{t('picker.no_match')}</p>}
    </div>
  )
}

/** The agent in use and its models first, then those installed, then the rest. */
export function findModels(list: AgentList, query: string, current: AgentKind): Hit[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const has = (text: string): boolean => words.every((word) => text.toLocaleLowerCase().includes(word))
  const rank = ({ id, installed }: AgentInfo): number => (id === current ? 0 : installed ? 1 : 2)
  const agents = list.agents.filter(({ installed, off, id }) => !installed || !off || id === current).toSorted((a, b) => rank(a) - rank(b))
  const hits: Hit[] = agents.filter(({ name }) => has(name)).map((agent) => ({ agent, model: null }))
  for (const agent of agents) {
    if (hits.length >= SHOWN) break
    if (agent.installed) hits.push(...agent.models.filter(({ id, label }) => has(`${agent.name} ${label} ${id}`)).slice(0, SHOWN).map(({ id }) => ({ agent, model: id })))
  }
  return hits.slice(0, SHOWN)
}
