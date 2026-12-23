import { useState } from 'react'
import { CATALOG, Category, type Entry, entryFor } from '../../../core/mcp/catalog'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field, TextArea } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Setting, SettingGroup } from '../../kit/setting'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import styles from './mcp.module.css'

/** Servers to add with one press, or from a text that says how to reach one. */
export function AddServer({ onAdded }: { onAdded: (ids: string[]) => void }) {
  const list = useLive(live.mcp.list, 'all')
  const [query, setQuery] = useState('')
  const [token, setToken] = useState<Entry | null>(null)
  if (!list) return null
  const have = new Set(list.servers.flatMap(({ http, line }) => (http ? [entryFor(line)?.id] : [])))
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const shown = CATALOG.filter(({ id, name }) => words.every((word) => `${name} ${t(`mcpcat.${id}`)}`.toLocaleLowerCase().includes(word)))
  const add = async (entry: Entry): Promise<void> => {
    const id = await attempt(() => api.mcp.addOffered(entry.id, null))
    if (id) toast({ title: t('mcp.added', { name: entry.name }), tone: 'ok' })
  }
  return (
    <>
      <Paste onAdded={onAdded} />
      <SettingGroup title={t('mcp.catalog')} hint={t('mcp.sign_in_note')} action={<Field small icon="search" className={styles.search} aria-label={t('mcp.search')} placeholder={t('mcp.search')} value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} />} />
      {Category.ALL.map((category) => {
        const entries = shown.filter((entry) => entry.category === category)
        return entries.length > 0 && (
          <SettingGroup key={category} title={t(Category.key(category))}>
            {entries.map((entry) => (
              <Setting key={entry.id} label={entry.name} hint={t(`mcpcat.${entry.id}`)}>
                {have.has(entry.id) ? <span className={styles.have}><Icon name="check" size={13} />{t('mcp.in_list')}</span> : <Button small data-testid={`mcp-add-${entry.id}`} onClick={() => (entry.token_header ? setToken(entry) : add(entry))}>{t('mcp.add')}{entry.token_header && '…'}</Button>}
              </Setting>
            ))}
          </SettingGroup>
        )
      })}
      {shown.length === 0 && <p className={styles.none}>{t('mcp.no_match')}</p>}
      {token && <AskToken entry={token} onClose={() => setToken(null)} />}
    </>
  )
}

function Paste({ onAdded }: { onAdded: (ids: string[]) => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const add = async (): Promise<void> => {
    if (!text.trim()) return
    try {
      const ids = await api.mcp.addText(text)
      setText('')
      toast({ title: t('mcp.added_n', { n: ids.length }), tone: 'ok' })
      onAdded(ids)
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  return (
    <SettingGroup title={t('mcp.custom')} hint={t('mcp.custom_hint')}>
      <div className={styles.paste}>
        <TextArea className="mono" rows={3} maxRows={12} data-testid="mcp-paste" aria-label={t('mcp.custom')} placeholder="https://mcp.example.com/mcp" value={text} onChange={(next) => { setText(next); setError(null) }} onEnter={text.includes('\n') ? undefined : add} />
        <div className="row gap8">{error && <p role="alert" className={styles.error}>{error}</p>}<Button className={styles.end} disabled={!text.trim()} onClick={add}>{t('mcp.add')}</Button></div>
      </div>
    </SettingGroup>
  )
}

/** The token goes into this computer's keychain and is not shown again. */
function AskToken({ entry, onClose }: { entry: Entry; onClose: () => void }) {
  const [token, setToken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const add = async (): Promise<void> => {
    if (!token.trim()) return
    try {
      await api.mcp.addOffered(entry.id, token)
      toast({ title: t('mcp.added', { name: entry.name }), tone: 'ok' })
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  return (
    <Dialog title={t('mcp.token_ask', { name: entry.name })} width={440} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!token.trim()} onClick={add}>{t('mcp.add')}</Button></>}>
      <div className="col gap8">
        <Field autoFocus type="password" autoComplete="off" data-testid="mcp-token" aria-label={t('mcp.token')} placeholder={t('mcp.token')} value={token} onChange={setToken} onEnter={add} />
        {error ? <p role="alert" className={styles.error}>{error}</p> : <p className={styles.hint}>{t('mcp.token_note')}</p>}
      </div>
    </Dialog>
  )
}
