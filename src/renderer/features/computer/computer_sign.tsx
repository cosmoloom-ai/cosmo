import { useEffect } from 'react'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Kbd } from '../../kit/text'
import { useKeys } from '../../lib/commands'
import { t, useLocale } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import styles from './computer.module.css'

/** Over all windows of all apps while an agent uses the computer: who it is, and the stop. */
export function ComputerSign() {
  useLocale()
  const now = useLive(live.computer.users, 'all')
  const key = useKeys('computer.stop')
  // Nothing but the strip is painted.
  useEffect(() => void (document.documentElement.dataset.view = 'sign'), [])
  if (!now?.users.length) return null
  const [first] = now.users
  return (
    <div className={styles.sign} role="status">
      <Icon name="monitor-check" />
      <span className="cut">{now.users.length > 1 ? t('computer.sign_many', { n: now.users.length }) : t('computer.sign', { name: first!.title })}</span>
      {now.key && key && <Kbd>{key}</Kbd>}
      <Button small kind="danger" onClick={() => void api.computer.stop()}>{t('computer.stop')}</Button>
    </div>
  )
}
