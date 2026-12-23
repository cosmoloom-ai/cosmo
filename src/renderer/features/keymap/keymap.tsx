import { useState } from 'react'
import { Dialog } from '../../kit/dialog'
import { Field } from '../../kit/field'
import { Cut, Kbd, Muted, SectionLabel } from '../../kit/text'
import { t } from '../../lib/i18n'
import { filterKeys, keyGroups } from '../../lib/keymap'
import styles from './keymap.module.css'

/** Every shortcut on one page. Escape empties the filter first, then closes. */
export default function Keymap({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('')
  const groups = filterKeys(keyGroups(), query)
  return (
    <Dialog title={t('keymap.title')} icon="keyboard" width={920} top={120} bodyClass={styles.body} onClose={onClose}>
      <div className={styles.filter}>
        <Field autoFocus icon="search" aria-label={t('keymap.filter_hint')} placeholder={t('keymap.filter_hint')} value={query} onChange={setQuery} onEscape={query ? () => setQuery('') : undefined} />
      </div>
      <div className={styles.groups}>
        {groups.map(({ title, rows }) => (
          <section key={title} className={styles.group}>
            <SectionLabel>{title}</SectionLabel>
            {rows.map(({ id, label, keys }) => <div key={id} className={styles.row}><Cut>{label}</Cut><Kbd>{keys}</Kbd></div>)}
          </section>
        ))}
      </div>
      {!groups.length && <Muted>{t('keymap.no_match')}</Muted>}
    </Dialog>
  )
}
