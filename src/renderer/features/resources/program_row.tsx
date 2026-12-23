import type { CSSProperties } from 'react'
import type { ProgramUse } from '../../../shared/resources'
import { IconButton } from '../../kit/button'
import { StatusDot } from '../../kit/status'
import { Cut } from '../../kit/text'
import { percent } from '../../lib/format'
import { t } from '../../lib/i18n'
import { onRowEnter, OwnerMark, showOwner, titleOf } from '../programs/programs'
import styles from './resources.module.css'
import { memorySize } from './size'
import { Spark } from './trend'

interface RowProps {
  program: ProgramUse
  /** The top of every row's course. */
  top: number
  onSleep: (program: ProgramUse) => void
  onStop: (program: ProgramUse) => void
  onClose: (program: ProgramUse) => void
}

/** An agent or a terminal with all it started: what it takes, and ending it in the mildest way there is for it. */
export function ProgramRow({ program, top, onSleep, onStop, onClose }: RowProps) {
  const { owner, depth, cpu, memory, history, busiest, machine, sleeps } = program
  return (
    <li className={styles.row} data-row data-testid={`use-${owner.id}`} tabIndex={-1} onKeyDown={onRowEnter(() => showOwner(owner))}>
      <div className={styles.name} style={{ '--depth': Math.min(depth, 4) } as CSSProperties}>
        <span className={styles.dot}>{owner.status && <StatusDot status={owner.status} label={t(`work.status.${owner.status}`)} />}</span>
        <OwnerMark owner={owner} />
        <button type="button" className={styles.title} onClick={() => showOwner(owner)}><Cut>{titleOf(owner)}</Cut></button>
        {machine ? <span className={`${styles.runs} cut`} data-tip={t('resources.not_counted')}>{t('resources.on_machine', { machine })}</span> : busiest && <Cut className={styles.runs}>{t('resources.runs', { program: busiest })}</Cut>}
      </div>
      <Spark values={history} top={top} />
      <span className={styles.cpu}>{history.length ? percent(cpu) : '–'}</span>
      <span className={styles.memory}>{memorySize(memory)}</span>
      <span className={styles.act}>
        {owner.kind === 'terminal' ? <IconButton icon="x" tip={t('resources.close_terminal')} onClick={() => onClose(program)} />
          : sleeps ? <IconButton icon="moon-star" tip={t('resources.sleep')} onClick={() => onSleep(program)} />
          : <IconButton icon="square-stop" tip={`${t('resources.stop')}…`} onClick={() => onStop(program)} />}
      </span>
    </li>
  )
}
