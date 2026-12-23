import { memo, type MouseEvent } from 'react'
import type { TaskInfo } from '../../../../shared/tasks'
import type { Work } from '../../../../shared/work'
import { cx } from '../../../kit/cx'
import { Icon } from '../../../kit/icon'
import { AgentGlyph, StatusDot } from '../../../kit/status'
import { t, useLocale } from '../../../lib/i18n'
import { AskButtons } from '../../work/asks'
import { isDecision, saying, speaker } from '../../work/work'
import { counted } from '../overview/names'
import { useOwner } from './owner'
import styles from './tasks.module.css'

interface TaskProps {
  root: string
  task: TaskInfo
  work: Work | null
  /** Its panel is open. */
  open: boolean
  picked: boolean
  /** The keyboard starts here. */
  first: boolean
  onPick: (event: MouseEvent, id: string) => void
  onContextMenu: (event: MouseEvent, id: string) => void
  /** As a row of the list instead of a card of the board. */
  row?: boolean
}

/** Whether what its session does is worth a line: a session that ended says nothing new on a task that is done or not started. */
const speaks = (task: TaskInfo, work: Work | null): work is Work => work !== null && (work.live || task.status === 'doing' || task.status === 'review')

/** A task on the board or in the list. */
export const TaskCard = memo(function TaskCard({ root, task, work, open, picked, first, onPick, onContextMenu, row }: TaskProps) {
  useLocale()
  const owner = useOwner(root, task)
  const who = speaks(task, work) ? speaker(work) : null
  const ask = who?.asks[0]
  const met = task.criteria.filter((criterion) => criterion.met).length
  return (
    <div
      role="option" aria-selected={picked} tabIndex={open || first ? 0 : -1} data-task={task.id} data-glide={task.id} data-open={open || undefined} data-picked={picked || undefined}
      className={cx(row ? styles.row : styles.card, task.status === 'done' && styles.done)} onClick={(event) => onPick(event, task.id)} onContextMenu={(event) => onContextMenu(event, task.id)}
    >
      {row && (who ? <StatusDot status={who.status} label={t(`work.status.${who.status}`)} /> : <Icon name={task.status === 'done' ? 'circle-check' : 'circle'} size={13} className={styles.sign} />)}
      <span className={styles.title}>{task.title || t('tasks.untitled')}</span>
      {who && (
        <span className={styles.live} data-status={who.status}>
          {!row && <StatusDot status={who.status} label={t(`work.status.${who.status}`)} />}
          <AgentGlyph agent={who.agent} size={13} /><span className="cut">{saying(who)}</span>
          {ask && isDecision(ask) && <span className={styles.answers} onClick={(event) => event.stopPropagation()}><AskButtons work={who} ask={ask} /></span>}
        </span>
      )}
      <span className={styles.facts}>
        <span className={styles.marks}>
          {task.waits.length > 0 && <span data-tip={t('plan.waits_hint')}><Icon name="hourglass" size={12} />{counted('plan.waits', task.waits.length)}</span>}
          {task.criteria.length > 0 && <span data-tip={t('plan.criteria_met', { n: met, total: task.criteria.length })}><Icon name="list-checks" size={12} />{met}/{task.criteria.length}</span>}
          {task.requirements.length > 0 && <span className="mono">{task.requirements.slice(0, 2).join(' ')}{task.requirements.length > 2 && ` +${task.requirements.length - 2}`}</span>}
        </span>
        {!who && owner.glyph && <span className={styles.owner} data-tip={owner.name}>{owner.glyph}</span>}
      </span>
    </div>
  )
})
