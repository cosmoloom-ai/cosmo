import { type ReactNode, useId, useState } from 'react'
import * as tech from '../../../../core/tech'
import { cx } from '../../../kit/cx'
import { Field, TextArea } from '../../../kit/field'
import { Icon } from '../../../kit/icon'
import { Menu, Select, useCloseMenu } from '../../../kit/menu'
import { t } from '../../../lib/i18n'
import { findLogos, Logo, logoTitle } from '../canvas/logo'
import styles from './inspector.module.css'

interface TextProps {
  /** `diagrams.f_<name>` is its label. */
  name: string
  value: string
  form?: 'lines' | 'code'
  onChange: (value: string) => void
}

/** A text that is written into the diagram as it is typed. What is half written stays as it was typed until the field is left. */
export function TextRow({ name, value, form, onChange }: TextProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const change = (next: string): void => {
    setDraft(next)
    onChange(next)
  }
  const shared = { value: draft ?? value, onChange: change, onBlur: () => setDraft(null), 'data-testid': `diagram-f-${name}` }
  return (
    <label className={styles.field}>
      <span>{t(`diagrams.f_${name}`)}</span>
      {form ? <TextArea rows={form === 'code' ? 3 : 2} maxRows={12} className={cx(form === 'code' && styles.code)} {...shared} /> : <Field {...shared} />}
    </label>
  )
}

interface ChoiceProps<T extends string> {
  label: string
  value: T | null
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
}

export function ChoiceRow<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <div className={styles.field}>
      <span>{label}</span>
      <Select name={label} value={value} options={options} onChange={onChange} className={styles.select} />
    </div>
  )
}

export function LogoRow({ value, onChange }: { value: string | null; onChange: (title: string | null) => void }) {
  const id = useId()
  const slug = value ? tech.find(value) : null
  return (
    <div className={styles.field}>
      <span id={id}>{t('diagrams.f_tech')}</span>
      <Menu role="dialog" className={styles.logos} trigger={
        <button type="button" className={styles.logo} aria-labelledby={id} data-testid="diagram-logo">
          {slug && <Logo slug={slug} size={16} />}
          <span className={cx('cut', !value && 'dim')}>{value ?? t('diagrams.logo_none')}</span>
          <Icon name="chevron-down" size={13} />
        </button>
      }><Logos onPick={onChange} /></Menu>
    </div>
  )
}

function Logos({ onPick }: { onPick: (title: string | null) => void }) {
  const close = useCloseMenu()
  const [query, setQuery] = useState('')
  const pick = (title: string | null): void => {
    close()
    onPick(title)
  }
  const row = (slug: string): ReactNode => <button key={slug} type="button" onClick={() => pick(logoTitle(slug))}><Logo slug={slug} size={16} /><span className="cut">{logoTitle(slug)}</span></button>
  const found = query.trim() ? findLogos(query) : null
  return (
    <>
      <Field autoFocus icon="search" value={query} onChange={setQuery} placeholder={t('diagrams.logo_search')} aria-label={t('diagrams.logo_search')} onEnter={() => { if (found?.[0]) pick(logoTitle(found[0])) }} />
      <div className={styles.logoList}>
        {found ? found.map(row) : (
          <>
            <button type="button" onClick={() => pick(null)}><Icon name="minus" size={16} />{t('diagrams.logo_none')}</button>
            {tech.GROUPS.map(([id, slugs]) => <section key={id}><h3>{t(`dtech.${id}`)}</h3>{slugs.map(row)}</section>)}
          </>
        )}
        {found?.length === 0 && <p className={styles.none}>{t('diagrams.logo_no_match')}</p>}
      </div>
    </>
  )
}
