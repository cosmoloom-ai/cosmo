import { useEffect, useRef, useState } from 'react'
import type { PluginPreview } from '../../../shared/plugins'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Busy } from '../../kit/status'
import { Note } from '../../kit/text'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { Commands } from './commands'
import styles from './plugins.module.css'

/** Asks where a plugin is, then shows what it brings. */
export function AddPlugin({ onClose }: { onClose: () => void }) {
  const [from, setFrom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<PluginPreview | null>(null)
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
    }
  }, [])
  const look = async (place: string): Promise<void> => {
    if (!place.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const found = await api.plugins.prepare(place)
      if (closed.current) void api.plugins.cancel(found.id)
      else setPreview(found)
    } catch (reason) {
      setError((reason as Error).message)
    }
    setBusy(false)
  }
  const choose = async (): Promise<void> => {
    const folder = await api.plugins.chooseFolder()
    if (!folder) return
    setFrom(folder)
    await look(folder)
  }
  if (preview) return <InstallPlugin preview={preview} onClose={onClose} />
  return (
    <Dialog
      title={t('plugins.add')} width={520} onClose={onClose}
      footer={<><Button className="start" onClick={choose} disabled={busy}>{t('plugins.choose_folder')}</Button><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!from.trim() || busy} onClick={() => look(from)}>{t('plugins.look')}</Button></>}
    >
      <div className="col gap8">
        <Field autoFocus className="mono" data-testid="plugin-from" aria-label={t('plugins.add_placeholder')} placeholder="owner/repo" value={from} onChange={setFrom} onEnter={() => look(from)} disabled={busy} />
        {busy ? <Busy>{t('plugins.fetching')}</Busy> : error ? <p role="alert" className={styles.error}>{error}</p> : <p className={styles.hint}>{t('plugins.add_hint')}</p>}
      </div>
    </Dialog>
  )
}

/** A plugin of the project's own, to be written: it needs only a name. */
export function NewPlugin({ root, onMade, onClose }: { root: string; onMade: (id: string) => void; onClose: () => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const make = async (): Promise<void> => {
    if (!name.trim()) return
    try {
      onMade(await api.plugins.create(root, name))
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
    }
  }
  return (
    <Dialog title={t('plugins.new')} width={420} onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!name.trim()} onClick={make}>{t('plugins.create_button')}</Button></>}>
      <div className="col gap8">
        <Field autoFocus aria-label={t('plugins.name_placeholder')} placeholder={t('plugins.name_placeholder')} value={name} onChange={setName} onEnter={make} />
        {error ? <p role="alert" className={styles.error}>{error}</p> : <p className={styles.hint}>{t('plugins.new_hint')}</p>}
      </div>
    </Dialog>
  )
}

/** Everything a plugin brings and runs, before it is on this computer. */
export function InstallPlugin({ preview, onClose }: { preview: PluginPreview; onClose: () => void }) {
  const { id, how, name, version, replaces, github, commit, folder, skills, commands, warnings, description } = preview
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const leave = (): void => {
    if (busy) return
    void api.plugins.cancel(id)
    onClose()
  }
  const install = async (): Promise<void> => {
    setBusy(true)
    try {
      await api.plugins.install(id)
      toast({ title: t(how === 'update' ? 'plugins.updated_toast' : how === 'link' ? 'plugins.linked_toast' : 'plugins.installed_toast', { name }), tone: 'ok' })
      onClose()
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }
  const from = [github ?? folder, commit?.slice(0, 7), replaces ? t('plugins.from_version', { old: replaces, version }) : version].filter(Boolean).join(' · ')
  return (
    <Dialog
      question keep title={t(how === 'update' ? 'plugins.update_ask' : 'plugins.install_ask', { name })} width={600} onClose={leave}
      footer={
        <>
          {busy && <span className="start"><Busy>{t('plugins.installing')}</Busy></span>}
          <Button kind="ghost" disabled={busy} onClick={leave}>{t('common.cancel')}</Button>
          {/* Installing again would start from a preview that is gone. */}
          {!error && <Button kind="primary" disabled={busy} onClick={install}>{t(how === 'update' ? 'plugins.update' : 'plugins.install')}</Button>}
        </>
      }
    >
      <div className={styles.preview}>
        <div><p>{description}</p><p className={styles.hint}>{from}</p></div>
        {error && <pre role="alert" className={styles.failure}>{error}</pre>}
        <section>
          <h4>{t('plugins.commands')}</h4>
          {commands.length > 0 ? <><Commands commands={commands} /><Note tone="wait">{t('plugins.trust_warning')}</Note></> : <p className={styles.hint}>{t('plugins.no_commands')}</p>}
        </section>
        <section>
          <h4>{t('plugins.skills_added')}</h4>
          {skills.length > 0 ? <ul className={styles.skills}>{skills.map((skill) => <li key={skill.name}><strong>{skill.name}</strong><span>{skill.description}</span></li>)}</ul> : <p className={styles.hint}>{t('plugins.no_skills')}</p>}
        </section>
        {warnings.length > 0 && <ul className={styles.warnings}>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      </div>
    </Dialog>
  )
}
