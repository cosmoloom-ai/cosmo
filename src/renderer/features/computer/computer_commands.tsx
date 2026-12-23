import { useState } from 'react'
import { Dialog } from '../../kit/dialog'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { usePage } from '../../lib/nav'
import { ComputerDetails } from './computer_details'

/** The commands of computer use, for the task on screen. */
export function ComputerCommands() {
  const page = usePage()
  const session = page.place === 'task' ? page.run : null
  const [asking, setAsking] = useState<string | null>(null)
  useCommand('computer.allow', () => setAsking(session), session !== null)
  // The same key works in every other app; there the main process hears it.
  useCommand('computer.stop', () => void api.computer.stop())
  if (!asking || asking !== session) return null
  return <Dialog name={t('computer.allow')} width={380} onClose={() => setAsking(null)}><ComputerDetails session={asking} /></Dialog>
}
