import { useState } from 'react'
import type { Check, Level } from '../../../core/doctor'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Setting } from '../../kit/setting'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useRoot } from '../../lib/nav'
import { inSight } from './page'
import styles from './doctor.module.css'

const ORDER: readonly Level[] = ['fail', 'warn', 'pass']
const ICONS = { fail: 'circle-x', warn: 'circle-dashed', pass: 'circle-check' } as const

/** Looks whether this computer and the project have what agents need, and says what to do about what is missing. */
export function Doctor() {
  const root = useRoot()
  const [checks, setChecks] = useState<Check[] | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (): Promise<void> => {
    setBusy(true)
    const found = await attempt(() => api.settings.doctor(root))
    setBusy(false)
    if (found) setChecks(found.toSorted((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level)))
  }
  const wrong = checks?.filter(({ level }) => level !== 'pass').length ?? 0
  return (
    <Setting name="settings.doctor" hint={checks ? (wrong ? t('doctor_ui.found', { n: wrong }) : t('doctor_ui.fine')) : t('doctor_ui.hint')} below={checks && <ul ref={inSight} className={styles.checks} data-testid="doctor">{checks.map((check) => <Result key={`${check.id} ${check.message}`} {...check} />)}</ul>}>
      <Button small disabled={busy} onClick={run}>{t(busy ? 'doctor_ui.running' : 'doctor_ui.run')}</Button>
    </Setting>
  )
}

const Result = ({ level, message, fix }: Check) => (
  <li data-level={level}>
    <Icon name={ICONS[level]} aria-label={t(`doctor_ui.${level}`)} />
    <div>{message}{fix && <p className="selectable">{fix}</p>}</div>
  </li>
)
