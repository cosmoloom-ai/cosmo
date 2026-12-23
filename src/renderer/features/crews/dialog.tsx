import { useState } from 'react'
import type { OverlayProps } from '../../app/overlays'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { t } from '../../lib/i18n'
import { useRoot } from '../../lib/nav'
import { CrewTemplates } from './crew_list'
import { useCrew } from './crews'
import styles from './dialog.module.css'
import { CrewEditor } from './editor'

/** One crew over the window; without an id, first what to make it from. */
export default function CrewDialog({ id, onClose }: OverlayProps<'crew'>) {
  const root = useRoot()
  const [made, setMade] = useState<string | null>(null)
  const [crew, change] = useCrew(root, id ?? made ?? '')
  if (!root) return null
  return (
    <Dialog
      title={t(crew ? 'crew.edit' : 'crew.new')} width={760} onClose={onClose} bodyClass={styles.body}
      footer={crew && <Button kind="primary" onClick={onClose}>{t('crew.done')}</Button>}
    >
      {crew ? <CrewEditor crew={crew} onChange={change} /> : <CrewTemplates root={root} onMade={setMade} />}
    </Dialog>
  )
}
