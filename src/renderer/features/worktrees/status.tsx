import type { LaneColor, LaneIcon } from '../../../core/workspace_lanes'
import type { Lane } from '../../../shared/board'
import { Icon, type IconName } from '../../kit/icon'
import { MenuItem } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import styles from './worktrees.module.css'

const NONE: readonly Lane[] = []
/** The statuses a worktree can have, in the order of the board's lanes. */
export const useLanes = (): readonly Lane[] => useLive(live.board.lanes, 'all') ?? NONE

export const laneName = (lane: Lane): string => (lane.usual ? t(`side.status_${lane.id.replaceAll('-', '_')}`) : lane.label)

/** Names of old lanes share the colours of the others. `waiting` is not orange: that says "your turn", and a status says nothing of the kind. */
export const LANE_COLORS: Record<LaneColor, string> = {
  plain: 'var(--fg3)', blue: 'var(--run)', teal: 'var(--t-teal)', violet: 'var(--t-violet)', orange: 'var(--t-orange)', green: 'var(--done)', red: 'var(--t-red)', gray: 'var(--idle)',
  running: 'var(--run)', waiting: 'var(--t-violet)', done: 'var(--done)'
}
export const LANE_ICONS: Record<LaneIcon, IconName> = {
  ring: 'circle', dot: 'circle-dot', spinner: 'loader-circle', dashed: 'circle-dashed', ellipsis: 'circle-ellipsis', 'pull-request': 'git-pull-request', timer: 'timer', flag: 'flag',
  alert: 'circle-alert', pause: 'circle-pause', play: 'circle-play', check: 'circle-check', ban: 'ban'
}

export const LaneSign = ({ lane: { icon, color }, size = 14 }: { lane: Pick<Lane, 'icon' | 'color'>; size?: number }) => <Icon name={LANE_ICONS[icon as LaneIcon]} color={LANE_COLORS[color as LaneColor]} size={size} />

/** The statuses as items of a menu. `keys`: the digits that do the same on the board. */
export const StatusItems = ({ value, keys, onPick }: { value: string | null; keys?: boolean; onPick: (id: string) => void }) => useLanes().map((lane, n) => (
  <MenuItem key={lane.id} lead={<LaneSign lane={lane} />} checked={lane.id === value} trail={keys && n < 9 && <kbd>{n + 1}</kbd>} onClick={() => onPick(lane.id)}>{laneName(lane)}</MenuItem>
))

/** The status a worktree was given. An agent may use a word of its own. */
export function StatusChip({ status }: { status: string }) {
  const lane = useLanes().find(({ id }) => id === status)
  return <span className={styles.card} data-card={status}>{lane && <LaneSign lane={lane} size={11} />}{lane ? laneName(lane) : status}</span>
}
