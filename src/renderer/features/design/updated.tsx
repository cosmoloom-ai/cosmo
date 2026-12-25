import type { Part } from '../../../shared/design_updates'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Leaving } from '../../kit/leave'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import styles from './design.module.css'

/** Over a contract or a screen that Cosmo brought up to date with the code: that it did, and the way back. A diagram says so itself, on its canvas. */
export function Updated({ root, part, rel }: { root: string; part: Part; rel: string }) {
  const state = useLive(live.designUpdates.state, root)
  if (!state?.undoable.includes(rel)) return null
  return (
    <Leaving role="status" className={styles.updated}>
      <Icon name="file-pen" size={14} />
      <span className="grow">{t('updates.changed')}</span>
      <Button kind="ghost" small onClick={() => void attempt(() => api.designUpdates.undo(root, part, rel))}>{t('common.undo')}</Button>
      <IconButton icon="x" size={26} tip={t('common.close')} onClick={() => void attempt(() => api.designUpdates.seen(root, rel))} />
    </Leaving>
  )
}
