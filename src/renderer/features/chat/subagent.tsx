import { useEffect, useRef } from 'react'
import type { SessionKey } from '../../../shared/session'
import { IconButton } from '../../kit/button'
import { useLeave } from '../../kit/leave'
import { Busy } from '../../kit/status'
import { Empty } from '../../kit/text'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import type { Acts } from './acts'
import { Conversation } from './conversation'
import styles from './subagent.module.css'

/** Which helper is looked at: the tool call that started it, and what it was told to do. */
export interface Subagent {
  tool: string
  name: string
}

const ACTS: Acts = {}

/** What a helper of the agent did, over the chat it belongs to; the chat stays where it was. */
export function SubagentView({ session, cwd, subagent: { tool, name }, working, onClose }: { session: SessionKey; cwd: string; subagent: Subagent; working: boolean; onClose: () => void }) {
  const state = useLive(live.chat.subagent, { ...session, tool })
  const view = useRef<HTMLElement>(null)
  useEffect(() => {
    const owner = document.activeElement
    view.current?.focus()
    return () => (owner as HTMLElement | null)?.focus()
  }, [])
  const title = state?.title || name
  return (
    <section
      ref={useLeave(view)} className={styles.subagent} tabIndex={-1} aria-label={title}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.stopPropagation()
        onClose()
      }}
    >
      <header>
        <IconButton icon="arrow-left" tip={t('chat.back_to_chat')} onClick={onClose} />
        <b className="cut" data-tip={title} data-tip-when="cut">{title}</b>
        {state?.type && <small>{state.type}</small>}
      </header>
      {state === null
        ? <Empty icon="users" title={t('chat.no_subagent')} />
        : state && <Conversation session={session} cwd={cwd} name={title} entries={state.entries} working={working} acts={ACTS} now={working && <Busy>{t('work.status.working')}</Busy>} />}
    </section>
  )
}
