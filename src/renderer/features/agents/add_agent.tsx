import { useEffect, useState } from 'react'
import type { AgentKind } from '../../../core/providers'
import type { AgentOffer } from '../../../shared/agents'
import { Button } from '../../kit/button'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Setting, SettingGroup } from '../../kit/setting'
import { AgentGlyph, Busy } from '../../kit/status'
import { Cut } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './agents_page.module.css'

/** Agents that Cosmo does not know by itself: by their command, or from the registry of the protocol they speak. */
export function AddAgent({ onAdded }: { onAdded: (agent: AgentKind) => void }) {
  return (
    <>
      <Own onAdded={onAdded} />
      <Registry onOpen={onAdded} />
    </>
  )
}

function Own({ onAdded }: { onAdded: (agent: AgentKind) => void }) {
  const [name, setName] = useState('')
  const [line, setLine] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isAdding, setIsAdding] = useState(false)
  const ready = Boolean(name.trim() && line.trim()) && !isAdding
  const add = async (): Promise<void> => {
    if (!ready) return
    setIsAdding(true)
    try {
      onAdded(await api.agents.addOwn(name, line))
    } catch (reason) {
      setError((reason as Error).message)
      setIsAdding(false)
    }
  }
  return (
    <SettingGroup title={t('agents.own')} hint={t('agents.own_hint')}>
      <Setting label={t('agents.own_name')}><div className={styles.wide}><Field data-testid="own-agent-name" aria-label={t('agents.own_name')} value={name} onChange={setName} onEnter={add} /></div></Setting>
      <Setting label={t('settings.command')} hint={t('agents.own_command_hint')}><div className={styles.wide}><Field className="mono" data-testid="own-agent-command" aria-label={t('settings.command')} placeholder="my-agent --acp" value={line} onChange={(next) => { setLine(next); setError(null) }} onEnter={add} /></div></Setting>
      <div className={styles.addOwn}>{error && <p role="alert" className={styles.bad}>{error}</p>}<Button kind="primary" disabled={!ready} onClick={add}>{t('agents.add')}</Button></div>
    </SettingGroup>
  )
}

function Registry({ onOpen }: { onOpen: (agent: AgentKind) => void }) {
  const [offers, setOffers] = useState<AgentOffer[] | { error: string } | null>(null)
  const [query, setQuery] = useState('')
  /** The offers that are fetched now, by their ids. */
  const [adding, setAdding] = useState<readonly string[]>([])
  /** Whoever began to fetch it tells how that went. */
  const follow = async (id: string, fetching: Promise<unknown>): Promise<void> => {
    setAdding((all) => [...all, id])
    await fetching
    setOffers(await api.agents.offers().catch((reason: Error) => ({ error: reason.message })))
    setAdding((all) => all.filter((one) => one !== id))
  }
  const look = async (): Promise<void> => {
    const found = await api.agents.offers().catch((reason: Error) => ({ error: reason.message }))
    setOffers(found)
    // The user left the page while one was being fetched.
    for (const { id, adding } of Array.isArray(found) ? found : []) if (adding) void follow(id, api.agents.addOffered(id).catch(() => {}))
  }
  useEffect(() => void look(), [])

  const add = ({ id, name }: AgentOffer): Promise<void> => follow(id, attempt(async () => {
    await api.agents.addOffered(id)
    toast({ title: t('agents.added', { agent: name }), tone: 'ok' })
  }))
  const again = (): void => {
    setOffers(null)
    void look()
  }
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const all = Array.isArray(offers) ? offers : []
  const shown = all.filter(({ name, about }) => words.every((word) => `${name} ${about}`.toLocaleLowerCase().includes(word)))
  return (
    <SettingGroup title={t('agents.registry')} hint={t('agents.registry_hint')} action={all.length > 0 && <Field small icon="search" className={styles.search} aria-label={t('agents.search')} placeholder={t('agents.search')} value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} />}>
      {offers === null && <Setting label={<Busy>{t('agents.registry_asked')}</Busy>} />}
      {offers !== null && 'error' in offers && <Setting label={t('agents.registry_silent')} hint={offers.error}><Button small onClick={again}>{t('agents.check_again')}</Button></Setting>}
      {shown.map((offer) => (
        <Setting key={offer.id} label={<>{offer.name} <span className="dim">{offer.version}</span></>} lead={<AgentGlyph agent={offer.id} name={offer.name} size={20} />} hint={<About offer={offer} />}>
          <Act offer={offer} isAdding={adding.includes(offer.id)} onAdd={() => add(offer)} onOpen={onOpen} />
        </Setting>
      ))}
      {all.length > 0 && shown.length === 0 && <Setting label={<span className="dim">{t('agents.no_match')}</span>} />}
    </SettingGroup>
  )
}

/** What it is, and what adding it brings onto this computer. */
function About({ offer: { about, start, download, missing, licence } }: { offer: AgentOffer }) {
  const how = start === null ? t('agents.no_download') : missing ? t('agents.needs', { program: missing }) : download ? t('agents.downloads', { host: start }) : null
  return <>{about}<div className={styles.how}>{how ?? <Cut className="mono">{start!}</Cut>}{licence && ` · ${licence}`}</div></>
}

function Act({ offer, isAdding, onAdd, onOpen }: { offer: AgentOffer; isAdding: boolean; onAdd: () => void; onOpen: (agent: AgentKind) => void }) {
  const { id, added, version, start, missing, homepage } = offer
  if (isAdding) return <Busy>{t(offer.download ? 'agents.downloading' : 'agents.adding')}</Busy>
  if (added && added.version === version) return <Button small kind="ghost" onClick={() => onOpen(added.agent)}><Icon name="check" size={13} />{t('agents.on_list')}</Button>
  if (start === null || missing) return homepage ? <Button small icon="external-link" onClick={() => attempt(() => api.app.openLink(homepage))}>{t('agents.homepage')}</Button> : null
  return <Button small data-testid={`agent-add-${id}`} onClick={onAdd}>{t(added ? 'agents.update' : 'agents.add_this')}</Button>
}
