import { Icon } from '../../kit/icon'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import styles from './ports.module.css'

/** In the sidebar, only when there is something the user may not know of: servers whose agent or terminal is gone, port forwards that ended. */
export function PortTrouble() {
  const { left, broken } = useLive(live.ports.trouble, 'all') ?? { left: 0, broken: 0 }
  if (!left && !broken) return null
  const tip = [left > 0 && t('ports.trouble_left', { n: left }), broken > 0 && t('ports.trouble_broken', { n: broken })].filter(Boolean).join(' · ')
  return <button type="button" className={styles.trouble} data-testid="port-trouble" aria-label={tip} data-tip={tip} onClick={() => openOverlay('ports')}><Icon name="plug" size={14} />{left + broken}</button>
}
