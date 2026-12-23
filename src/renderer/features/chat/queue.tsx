import type { ChatState, SessionKey } from '../../../shared/session'
import { IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { MAC } from '../../lib/commands'
import styles from './composer.module.css'

export interface Editing {
  id: number
  text: string
}

interface QueueProps {
  session: SessionKey
  chat: ChatState
  /** The agent's name. */
  agent: string
  editing: number | null
  onEdit: (message: Editing) => void
  /** The agent takes a message in the middle of a turn. */
  canSteer: boolean
  /** A usage limit holds them, which is said right below with what can be done. */
  isLimited: boolean
}

/** Messages the agent gets when its turn is over: to change, to bring forward, to take back. By their id: one may leave at any moment. */
export function Queue({ session, chat: { queued, queued_ids, queue_paused }, agent, editing, onEdit, canSteer, isLimited }: QueueProps) {
  const act = (work: () => Promise<unknown>) => (): void => void attempt(work)
  return (
    <div className={styles.queue}>
      <header>
        <Icon name={queue_paused ? 'circle-pause' : 'clock'} size={13} />
        <span className="cut">{isLimited ? t('chat.queue_waits') : queue_paused ? t('chat.queue_paused') : t('chat.queue_note', { agent })}</span>
        {queued.length > 1 && !queue_paused && !isLimited && <button type="button" onClick={act(() => api.sessions.sendAllQueued(session))}>{t('chat.send_all')}</button>}
        {queue_paused && !isLimited && <button type="button" onClick={act(() => api.sessions.resumeQueue(session))}>{t('chat.resume_queue')}</button>}
      </header>
      {queued.map((text, i) => {
        const id = queued_ids[i]!
        return (
          <div key={id} data-editing={id === editing || undefined}>
            <span className="cut">{text}</span>
            <span className={styles.queueActions}>
              {canSteer && <IconButton icon="corner-down-right" size={24} tip={t(MAC ? 'chat.steer_mac' : 'chat.steer')} onClick={act(() => api.sessions.steerQueued(session, id))} />}
              {queued.length > 1 && <IconButton icon="arrow-up" size={24} tip={t('chat.move_up')} disabled={i === 0} onClick={act(() => api.sessions.moveQueued(session, id, -1))} />}
              {queued.length > 1 && <IconButton icon="arrow-down" size={24} tip={t('chat.move_down')} disabled={i === queued.length - 1} onClick={act(() => api.sessions.moveQueued(session, id, 1))} />}
              <IconButton icon="pencil" size={24} tip={t('chat.edit_queued')} onClick={() => onEdit({ id, text })} />
              <IconButton icon="trash" size={24} tip={t('chat.delete_queued')} onClick={act(() => api.sessions.removeQueued(session, id))} />
            </span>
          </div>
        )
      })}
    </div>
  )
}
