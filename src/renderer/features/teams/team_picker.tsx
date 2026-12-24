import { ANYONE } from '../../../shared/teams'
import { cx } from '../../kit/cx'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { openOverlay } from '../../lib/nav'
import { membersText, nameOf, teamText, useTeams } from './teams'

interface TeamPickerProps {
  /** null: the agent works alone. */
  value: string | null
  onChange: (team: string | null) => void
  side?: 'top' | 'bottom'
  className?: string
  /** Only its icon while the agent works alone. */
  quiet?: boolean
}

/** Chooses whether an agent does a task alone or divides it, and among whom. */
export function TeamPicker({ value, onChange, side = 'bottom', className, quiet = false }: TeamPickerProps) {
  const teams = useTeams()
  const says = teamText(teams, value)
  const isAlone = value === null || (value !== ANYONE && !teams?.some(({ id }) => id === value))
  const icon = isAlone ? 'user' : 'users'
  return (
    <Menu
      side={side}
      trigger={
        <button type="button" className={cx(className)} aria-label={`${t('team.who')}: ${says}`} data-tip={quiet && isAlone ? `${t('team.who')}: ${says}` : undefined} data-testid="team-picker">
          <Icon name={icon} size={13} />{!(quiet && isAlone) && <span className="cut">{says}</span>}<Icon name="chevron-down" size={12} />
        </button>
      }
    >
      <MenuItem icon="user" hint={t('team.alone_hint')} checked={isAlone} onClick={() => onChange(null)}>{t('team.alone')}</MenuItem>
      <MenuItem icon="split" hint={t('team.split_hint')} checked={value === ANYONE} onClick={() => onChange(ANYONE)}>{t('team.split')}</MenuItem>
      {teams?.map((team) => <MenuItem key={team.id} icon="users" hint={membersText(team)} checked={team.id === value} onClick={() => onChange(team.id)}>{nameOf(team)}</MenuItem>)}
      <MenuLine />
      <MenuItem icon="settings" onClick={() => openOverlay('settings', { section: 'teams' })}>{t(teams?.length ? 'team.edit_all' : 'team.set_up')}</MenuItem>
    </Menu>
  )
}
