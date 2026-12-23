import { Suspense, useEffect, useState } from 'react'
import type { RunInfo } from '../../../core/orchestrator'
import type { SessionKey } from '../../../shared/session'
import { Boundary } from '../../kit/boundary'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { t } from '../../lib/i18n'
import { later } from '../../lib/later'
import styles from './agent_terminal.module.css'

const SessionTerminal = later(async () => ({ default: (await import('../terminals/session_terminal')).SessionTerminal }))

/** After what it was opened for is over it stays this long: a sign-in asks one thing after the other. */
const STAYS_MS = 1500

/** Whether the agent's terminal is open in the talk. `isNeeded`: it shows something that nothing else can answer. */
export function useAgentTerminal(isNeeded: boolean): [isOpen: boolean, open: (isOpen: boolean) => void] {
  const [isOpen, setOpen] = useState(false)
  useEffect(() => {
    if (isNeeded || !isOpen) return
    const timer = window.setTimeout(() => setOpen(false), STAYS_MS)
    return () => window.clearTimeout(timer)
  }, [isNeeded, isOpen])
  return [isOpen, setOpen]
}

/** The agent's own terminal over the message box, for what only it takes an answer to: a sign-in, whether it trusts the folder. */
export function AgentTerminal({ session, run, agent, onClose }: { session: SessionKey; run: RunInfo; agent: string; onClose: () => void }) {
  return (
    <section ref={useLeave<HTMLElement>()} className={styles.box} aria-label={t('chat.its_terminal', { agent })} data-testid="agent-terminal">
      <header><Icon name="square-terminal" size={14} /><span className="cut">{t('chat.its_terminal', { agent })}</span><span className="grow" /><IconButton icon="x" size={22} tip={t('common.close')} onClick={onClose} /></header>
      <Boundary part="session terminal"><Suspense><SessionTerminal session={session} run={run} /></Suspense></Boundary>
    </section>
  )
}
