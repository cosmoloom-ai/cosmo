import { useState } from 'react'
import { IconButton } from '../../kit/button'
import { Menu } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import styles from './computer.module.css'
import { ComputerDetails } from './computer_details'

/** In the head of a task: whether its agent may use other apps, and what that means. */
export function ComputerButton({ session }: { session: string }) {
  const state = useLive(live.computer.state, session)
  const [open, setOpen] = useState(false)
  const allowed = state?.allowed ?? false
  return (
    <Menu
      align="end" role="dialog" className={styles.panel} onOpenChange={setOpen}
      trigger={<IconButton icon={allowed ? 'monitor-check' : 'monitor-off'} pressed={allowed} tip={t(state?.using ? 'computer.tip_using' : allowed ? 'computer.tip_on' : 'computer.tip_off')} />}
    >
      {open && <ComputerDetails session={session} />}
    </Menu>
  )
}
