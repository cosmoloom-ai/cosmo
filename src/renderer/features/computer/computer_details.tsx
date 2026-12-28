import { Button } from '../../kit/button'
import { Switch } from '../../kit/choice'
import { Icon } from '../../kit/icon'
import { Note } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import styles from './computer.module.css'

const ACCESS = ['accessibility', 'screen'] as const

/** Whether an agent may use other apps, what that means, what the system asks for, and how it is stopped. */
export function ComputerDetails({ session }: { session: string }) {
  const state = useLive(live.computer.details, session)
  const key = useKeys('computer.stop')
  if (!state) return null
  const { supported, allowed, using, access } = state
  return (
    <div className={styles.details}>
      <label className={styles.head}>
        <b>{t('computer.allow')}</b>
        <Switch on={allowed} disabled={!supported && !allowed} name={t('computer.allow')} onChange={(on) => void attempt(() => api.computer.allow(session, on))} />
      </label>
      {!supported && <Note>{t('computer.not_here')}</Note>}
      {supported && <ul>
        <li><Icon name="eye" />{t('computer.it_reads')}</li>
        <li><Icon name="mouse-pointer-click" />{t('computer.it_acts')}</li>
        <li><Icon name="octagon-x" />{key ? t('computer.you_stop', { key }) : t('computer.you_stop_sign')}</li>
      </ul>}
      {supported && access && (
        <div className={styles.access}>
          <small>{t('computer.access')}</small>
          {ACCESS.map((what) => ({ what, name: `computer.access_${what === 'accessibility' ? access.page : what}` })).map(({ what, name }) => (
            <div key={what}>
              <span><b>{t(name)}</b><small>{t(`${name}_hint`)}</small></span>
              {access[what] ? <span className={styles.given}><Icon name="check" />{t('computer.given')}</span> : <Button small onClick={() => void attempt(() => api.computer.openAccessSettings(what))}>{t('computer.open_settings')}</Button>}
            </div>
          ))}
        </div>
      )}
      {using && <Button kind="danger" onClick={() => void attempt(() => api.computer.stop())}>{t('computer.stop_now')}</Button>}
    </div>
  )
}
