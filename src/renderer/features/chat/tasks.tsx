import { flat } from '../../../shared/work'
import { Icon } from '../../kit/icon'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { Tag } from '../../kit/text'
import { t, useLocale } from '../../lib/i18n'
import { openWork, saying, useWork } from '../work/work'
import type { Entry } from './blocks'
import styles from './tasks.module.css'

/** The work an agent handed to others: who has it, and where it is now. Each leads to the talk with its agent. */
export function TaskCards({ root, tasks }: { root: string; tasks: readonly Entry<'task'>[] }) {
  useLocale()
  const work = flat(useWork() ?? [])
  return (
    <ul className={styles.tasks} aria-label={t('chat.tasks')}>
      {tasks.map(({ item: { id, title, agent } }) => {
        const one = work.find((each) => each.id === id && each.root === root)
        return (
          <li key={id}>
            <button type="button" disabled={!one} onClick={() => one && openWork(one)}>
              <AgentGlyph agent={agent} size={18} />
              <span className={styles.words}><span className={styles.title}><b className="cut">{one?.title ?? title}</b>{one?.role && <Tag>{one.role}</Tag>}</span><small className="cut">{one ? saying(one) : t('chat.task_gone')}</small></span>
              {one && <StatusDot status={one.status} label={t(`work.status.${one.status}`)} />}
              <Icon name="chevron-right" size={14} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
