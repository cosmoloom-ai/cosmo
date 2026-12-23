import type { MachineInfo, MachineState } from '../../../shared/machines'
import { Icon, type IconName } from '../../kit/icon'
import { WorkingDots } from '../../kit/status'
import { t } from '../../lib/i18n'
import styles from './machines.module.css'

const ICONS: Record<Exclude<MachineState, 'checking'>, IconName> = { unknown: 'circle-dashed', online: 'circle-check', auth: 'key-round', hostkey: 'circle-alert', error: 'circle-x', asleep: 'moon-star', gone: 'circle-x' }

export const StateIcon = ({ state, on }: Pick<MachineInfo, 'state' | 'on'>) => (
  <span className={styles.state} data-state={on ? state : 'off'}>{!on ? <Icon name="circle-dashed" size={14} /> : state === 'checking' ? <WorkingDots /> : <Icon name={ICONS[state]} size={14} />}</span>
)
export const stateText = ({ state, on }: Pick<MachineInfo, 'state' | 'on'>): string => t(on ? `machines.state_${state}` : 'machines.state_off')

/** How a machine stands, in a row of the list; with what it lacks, once that is known. */
export function StateMark({ machine }: { machine: MachineInfo }) {
  const { on, state, has } = machine
  const lacks = on && state === 'online' && has ? [!has.git && t('machines.no_git'), has.agents.length === 0 && t('machines.no_agent')].filter(Boolean) : []
  return <span className={styles.stands}><StateIcon {...machine} />{[stateText(machine), ...lacks].join(' · ')}</span>
}
