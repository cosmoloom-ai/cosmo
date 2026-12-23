import { Icon, type IconName } from '../kit/icon'
import { attempt } from '../kit/toasts'
import { runCommand } from '../lib/commands'
import { t } from '../lib/i18n'
import { api, live, useLive } from '../lib/ipc'
import { usePrefs } from '../lib/prefs'
import styles from './frame.module.css'

/** A new version of Cosmo that waits for the user, until they take it. */
export function UpdateSign() {
  const state = useLive(live.updates.state, 'all')
  if (!state) return null
  const { phase, offered, ready } = state
  const version = offered ?? ready ?? ''
  const row = (text: string, icon: IconName, press: () => Promise<void>) => (
    <button type="button" className={styles.update} data-testid="update-sign" onClick={() => void attempt(press)}><Icon name={icon} size={15} /><span className="cut">{text}</span></button>
  )
  switch (phase.kind) {
    case 'available':
      return row(t('update.pill_available', { version }), 'download', api.updates.download)
    case 'manual':
      return row(t('update.pill_manual', { version }), 'external-link', api.updates.openPage)
    case 'ready':
      return row(t('update.pill_restart'), 'rotate-cw', api.updates.restart)
    case 'downloading':
      return <div className={styles.update} role="status"><progress value={phase.part} aria-label={t('update.downloading', { version })} /><span className="cut">{t('update.pill_downloading')}</span></div>
    default:
      return null
  }
}

/** While the computer is kept awake whatever happens: easily forgotten, and it costs battery. A press lets it sleep again. */
export function AwakeSign() {
  const on = usePrefs((prefs) => prefs.keep_awake === 'on')
  if (!on) return null
  return <button type="button" className={styles.awake} data-testid="awake-sign" aria-label={t('awake.sign')} data-tip={t('awake.sign')} onClick={() => runCommand('app.keepAwake')}><Icon name="coffee" size={14} /></button>
}
