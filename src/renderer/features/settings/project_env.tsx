import { type ClipboardEvent, useEffect, useRef, useState } from 'react'
import type { Secret, Source } from '../../../core/project_env'
import type { ProjectSettings } from '../../../shared/settings'
import { Button, IconButton } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { Field } from '../../kit/field'
import { SavedField, Setting, SettingGroup } from '../../kit/setting'
import { Tag } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { inSight } from './page'
import styles from './project.module.css'

const added = (n: number): void => toast({ title: t('project_env.imported', { n }), tone: 'ok' })

/** The variables of a project: changed in place, added one by one, as a pasted `.env` text or from a file. */
export function Variables({ root, vars }: { root: string; vars: ProjectSettings['vars'] }) {
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [refused, setRefused] = useState<string | null>(null)
  const add = async (): Promise<void> => {
    if (!name.trim()) return
    try {
      const n = await api.projectSettings.addVars(root, name, value)
      if (name.includes('=')) added(n)
      setName('')
      setValue('')
    } catch (e) {
      setRefused((e as Error).message)
    }
  }
  const write = (text: string): void => {
    setName(text)
    setRefused(null)
  }
  // A field has one line: a text of several would lose its line ends.
  const paste = (event: ClipboardEvent): void => {
    const text = event.clipboardData.getData('text')
    if (!/\n/.test(text.trim()) || !text.includes('=')) return
    event.preventDefault()
    void attempt(async () => added(await api.projectSettings.addVars(root, text, '')))
  }
  const importFile = (): void => void attempt(async () => {
    const n = await api.projectSettings.importVars(root)
    if (n !== null) added(n)
  })
  return (
    <SettingGroup name="project_env.vars" hint={t('project_env.vars_hint')} action={<Button small onClick={importFile}>{t('project_env.import')}</Button>}>
      <div className={styles.pairs}>
        {vars.map(([key, now]) => (
          <div key={key}>
            <code>{key}</code>
            <SavedField className="mono" aria-label={key} value={now} onSave={(next) => attempt(() => api.projectSettings.setVar(root, key, next))} />
            <IconButton icon="trash" tip={t('project_env.remove', { name: key })} onClick={() => attempt(() => api.projectSettings.removeVar(root, key))} />
          </div>
        ))}
        <div>
          <Field className="mono" aria-label={t('project_env.key')} placeholder={t('project_env.key_placeholder')} value={name} onChange={write} onPaste={paste} onEnter={add} />
          <Field className="mono" aria-label={t('project_env.value')} placeholder={t('project_env.value_placeholder')} value={value} onChange={setValue} onEnter={add} />
          <IconButton icon="plus" tip={t('project_env.add_var')} disabled={!name.trim()} onClick={add} />
        </div>
        {refused && <p role="alert">{refused}</p>}
      </div>
    </SettingGroup>
  )
}

const SOURCES: Record<Source, string> = { value: 'project_env.this_device', one_password: '1Password', aws: 'AWS' }
const sourceName = (source: Source): string => (SOURCES[source].includes('.') ? t(SOURCES[source]) : SOURCES[source])
const FRESH: Secret = { name: '', source: 'value', reference: '', json_key: '', region: '', profile: '', account: '' }

/** Secrets: where each comes from. Their values are never shown, and read only when something starts. */
export function Secrets({ root, secrets }: { root: string; secrets: readonly Secret[] }) {
  const [editing, setEditing] = useState<string | null>(null)
  const [checked, setChecked] = useState<Record<string, string | null> | 'busy'>({})
  const check = (): void => void attempt(async () => {
    setChecked('busy')
    let found: Record<string, string | null> = {}
    try {
      found = Object.fromEntries((await api.projectSettings.checkSecrets(root)).map(({ name, error }) => [name, error]))
    } finally {
      setChecked(found)
    }
  })
  const save = (secret: Secret, value: string): void => void attempt(async () => {
    await api.projectSettings.setSecret(root, secret, value || null)
    setChecked({})
    setEditing(null)
  })
  const form = (from: Secret) => <SecretForm key={from.name} from={from} onSave={save} onCancel={() => setEditing(null)} />
  return (
    <SettingGroup
      name="project_env.secrets" hint={t('project_env.secrets_hint')}
      action={<>
        {secrets.length > 0 && <Button small kind="ghost" disabled={checked === 'busy'} onClick={check}>{t(checked === 'busy' ? 'project_env.checking' : 'project_env.check')}</Button>}
        {editing === null && <Button small icon="plus" onClick={() => setEditing('')}>{t('project_env.add_secret')}</Button>}
      </>}
    >
      {secrets.map((secret) => {
        if (secret.name === editing) return form(secret)
        const error = checked === 'busy' ? undefined : checked[secret.name]
        return (
          <Setting key={secret.name} label={<code>{secret.name}</code>} hint={error || (secret.source === 'value' ? sourceName('value') : `${sourceName(secret.source)} · ${secret.reference}`)}>
            {error !== undefined && <Tag tone={error ? 'err' : 'ok'}>{t(error ? 'project_env.failed' : 'project_env.ready')}</Tag>}
            <IconButton icon="pencil" tip={t('project_env.edit', { name: secret.name })} onClick={() => setEditing(secret.name)} />
            <IconButton icon="trash" tip={t('project_env.remove', { name: secret.name })} onClick={() => attempt(() => api.projectSettings.removeSecret(root, secret.name))} />
          </Setting>
        )
      })}
      {editing === '' && form(FRESH)}
    </SettingGroup>
  )
}

function SecretForm({ from, onSave, onCancel }: { from: Secret; onSave: (secret: Secret, value: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(from)
  const [value, setValue] = useState('')
  const known = from.name !== ''
  const { name, source } = draft
  // A form for another source is longer.
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => inSight(box.current), [source])
  // The value of a known one may stay as it is.
  const ready = name.trim() !== '' && (source === 'value' ? value !== '' || (known && from.source === 'value') : draft.reference.trim() !== '')
  const save = (): void => {
    if (ready) onSave({ ...draft, name: name.trim(), reference: draft.reference.trim() }, value)
  }
  const field = (key: 'reference' | 'json_key' | 'region' | 'profile' | 'account', placeholder: string) => (
    <label>{t(`project_env.${key}`)}<Field className="mono" placeholder={placeholder} value={draft[key]} onChange={(next) => setDraft({ ...draft, [key]: next })} onEnter={save} onEscape={onCancel} /></label>
  )
  return (
    <div ref={box} className={styles.form} data-testid="secret-form">
      <Segments label={t('project_env.source')} value={source} onChange={(next) => setDraft({ ...draft, source: next })} items={(Object.keys(SOURCES) as Source[]).map((of) => ({ value: of, label: sourceName(of) }))} />
      <label>{t('project_env.key')}<Field autoFocus={!known} disabled={known} className="mono" placeholder={t('project_env.secret_name')} value={name} onChange={(next) => setDraft({ ...draft, name: next })} onEnter={save} onEscape={onCancel} /></label>
      {source === 'value' && <label>{t('project_env.value')}<Field autoFocus={known} type="password" autoComplete="off" placeholder={known ? t('project_env.unchanged') : t('project_env.secret_value')} value={value} onChange={setValue} onEnter={save} onEscape={onCancel} /></label>}
      {source === 'one_password' && <>{field('reference', 'op://vault/item/field')}{field('account', 'my.1password.com')}</>}
      {source === 'aws' && <>{field('reference', 'prod/stripe')}{field('json_key', 'api_key')}{field('region', 'eu-central-1')}{field('profile', 'default')}</>}
      <div><Button small kind="ghost" onClick={onCancel}>{t('common.cancel')}</Button><Button small kind="primary" disabled={!ready} onClick={save}>{t('project_env.save_secret')}</Button></div>
    </div>
  )
}
