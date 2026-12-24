import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { shownAddress } from '../../../core/browser/address'
import { type Acting, type Ask, type BrowserKey, type BrowserState, type Found, MOST_TABS } from '../../../shared/browser'
import { Button, IconButton } from '../../kit/button'
import { Field } from '../../kit/field'
import { Icon, type IconName } from '../../kit/icon'
import { Leaving, useLeave } from '../../kit/leave'
import { AgentGlyph } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './browser.module.css'

interface TabsProps {
  state: BrowserState
  onNew: () => void
  onSelect: (id: string) => void
  onClose: (id: string) => void
}

/** The tabs, and one more. Before the first page there is one without a name, as in every browser. */
export function Tabs({ state: { tabs, active }, onNew, onSelect, onClose }: TabsProps) {
  const list = useRef<HTMLDivElement>(null)
  const keys = useKeys('browser.newTab')
  const isFull = tabs.length >= MOST_TABS
  const tip = isFull ? t('browser.tabs_full', { n: MOST_TABS }) : t('browser.new_tab')
  useEffect(() => void list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), [active, tabs.length])
  return (
    <div className={styles.tabs} data-tips="above">
      <div ref={list} className={styles.list} role="tablist" aria-label={t('browser.tabs')}>
        {tabs.length === 0 && (
          <span className={styles.tab} data-active>
            <button type="button" role="tab" aria-selected><Icon name="globe" size={12} /><span className="cut">{t('browser.untitled')}</span></button>
          </span>
        )}
        {tabs.map(({ id, title, url, icon }) => (
          <span key={id} className={styles.tab} data-active={id === active || undefined}>
            <button type="button" role="tab" aria-selected={id === active} onClick={() => onSelect(id)} onAuxClick={(event) => event.button === 1 && onClose(id)}>
              {icon ? <img src={icon} alt="" /> : <Icon name="globe" size={12} />}<span className="cut">{title || shownAddress(url) || t('browser.untitled')}</span>
            </button>
            <IconButton icon="x" size={20} iconSize={11} tip={t('browser.close_tab')} onClick={() => onClose(id)} />
          </span>
        ))}
      </div>
      <IconButton icon="plus" size={24} tip={keys && !isFull ? `${tip} · ${keys}` : tip} disabled={isFull} onClick={onNew} />
    </div>
  )
}

/** The agent that uses the browser, what it did last, and taking it over. */
export function ActingBar({ at, acting: { agent, name, did, paused } }: { at: BrowserKey; acting: Acting }) {
  const what = did && t(`browser.did_${did.kind}`, { what: did.kind === 'open' ? shownAddress(did.what) : did.what })
  return (
    <div ref={useLeave<HTMLDivElement>()} className={styles.strip} role="status" data-tone={paused ? undefined : 'run'}>
      <AgentGlyph agent={agent} name={name} size={14} />
      <b className="cut">{paused ? t('browser.yours', { agent: name }) : t('browser.uses', { agent: name })}</b>
      {!paused && what && <span className="cut dim">{what}</span>}
      <span className="grow" />
      <Button small onClick={() => void attempt(() => api.browser.takeOver(at, !paused))}>{t(paused ? 'browser.give_back' : 'browser.take_over')}</Button>
    </div>
  )
}

const size = (bytes: number): string => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`)

/** What the page asks: nothing of it happens before the user answers. */
export function AskStrip({ at, ask }: { at: BrowserKey; ask: Ask }) {
  const [text, setText] = useState(ask.kind === 'dialog' ? ask.value : '')
  const answer = (value: string | null): void => void attempt(() => api.browser.answer(at, ask.id, value))
  if (ask.kind === 'dialog') {
    const { dialog } = ask
    return (
      <Leaving
        as="form" className={styles.dialog} role="alertdialog" aria-label={ask.text}
        onSubmit={(event: FormEvent) => {
          event.preventDefault()
          answer(text)
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          answer(dialog === 'alert' ? '' : null)
        }}
      >
        <small>{t('browser.says', { site: shownAddress(ask.site) })}</small>
        <p className="selectable">{ask.text}</p>
        {dialog === 'prompt' && <Field value={text} onChange={setText} autoFocus aria-label={ask.text} />}
        <span className={styles.answers}>
          {dialog !== 'alert' && <Button small onClick={() => answer(null)}>{t('common.cancel')}</Button>}
          <Button small kind="primary" type="submit" autoFocus={dialog !== 'prompt'}>{t('browser.ok')}</Button>
        </span>
      </Leaving>
    )
  }
  const [icon, title, hint, yes]: [IconName, string, string | null, string] = ask.kind === 'permission' ? ['shield', t(`browser.may_${ask.permission}`, { site: shownAddress(ask.site) }), null, t('browser.allow')]
    : ask.kind === 'site' ? ['bot', t('browser.may_agent', { agent: ask.agent, site: shownAddress(ask.site) }), null, t('browser.allow')]
    : ask.kind === 'app' ? ['external-link', t('browser.launch', { app: ask.app }), ask.url, t('browser.launch_open')]
    : ['download', t('browser.download', { name: ask.name }), `${t('browser.download_hint', { site: shownAddress(ask.site) })}${ask.bytes > 0 ? ` · ${size(ask.bytes)}` : ''}`, t('browser.download_save')]
  return (
    <Leaving className={styles.strip} role="alert">
      <Icon name={icon} size={14} />
      <span className={styles.question}><b>{title}</b>{hint && <small className="cut">{hint}</small>}</span>
      <Button small onClick={() => answer(null)}>{t(ask.kind === 'app' || ask.kind === 'download' ? 'common.cancel' : 'browser.deny')}</Button>
      <Button small kind="primary" onClick={() => answer('')}>{yes}</Button>
    </Leaving>
  )
}

export function FindBar({ at, found, asked, onClose }: { at: BrowserKey; found: Found | null; asked: number; onClose: () => void }) {
  const [query, setQuery] = useState(found?.query ?? '')
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [asked])
  useEffect(() => () => void api.browser.find(at, '', {}).catch(() => {}), [at])
  const find = (text: string, how: { next?: boolean; back?: boolean } = {}): void => void attempt(() => api.browser.find(at, text, how))
  return (
    <div ref={useLeave<HTMLDivElement>()} className={styles.strip} role="search">
      <Field
        ref={field} small bare icon="search" className="grow" value={query} placeholder={t('browser.find')} aria-label={t('browser.find')} onEscape={onClose} onEnter={(event) => find(query, { next: true, back: event.shiftKey })}
        onChange={(text) => {
          setQuery(text)
          find(text)
        }}
      />
      <span className="dim" role="status">{query && found && (found.total > 0 ? t('browser.find_at', { n: found.current, total: found.total }) : t('browser.find_none'))}</span>
      <IconButton icon="chevron-up" size={24} tip={t('chat.find_older')} disabled={!found?.total} onClick={() => find(query, { next: true, back: true })} />
      <IconButton icon="chevron-down" size={24} tip={t('chat.find_newer')} disabled={!found?.total} onClick={() => find(query, { next: true })} />
      <IconButton icon="x" size={24} tip={t('common.close')} onClick={onClose} />
    </div>
  )
}
