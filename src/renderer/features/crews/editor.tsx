import type { Badge, Crew, Limits, Seat } from '../../../core/crew'
import { Button, IconButton } from '../../kit/button'
import { CREW_COLORS, CREW_ICONS } from '../../kit/badges'
import { Segments } from '../../kit/choice'
import { Icon } from '../../kit/icon'
import { Menu, MenuTitle } from '../../kit/menu'
import { SavedField, SavedArea, Setting, SettingGroup, Stepper } from '../../kit/setting'
import { CrewGlyph } from '../../kit/status'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { AgentPicker } from '../agents/picker'
import { instructionsOf } from './crews'
import styles from './crews.module.css'

/** A crew's name, its seats and its limits. Everything is saved as it is changed. */
export function CrewEditor({ crew, onChange }: { crew: Crew; onChange: (patch: Partial<Crew>) => void }) {
  const { leader, members, workplace, limits } = crew
  const setMember = (at: number, seat: Seat): void => onChange({ members: members.map((member, i) => (i === at ? seat : member)) })
  const setLimits = (patch: Partial<Limits>): void => onChange({ limits: { ...limits, ...patch } })
  const add = (): void => onChange({ members: [...members, newMember(crew)] })
  const remove = (at: number): void => {
    onChange({ members: members.toSpliced(at, 1) })
    toast({ id: 'crew-member', title: t('crew.removed', { role: members[at]!.role }), actions: [{ label: t('crew.undo'), run: () => onChange({ members }) }] })
  }
  return (
    <>
      <SettingGroup>
        <Setting lead={<BadgePick badge={crew.badge ?? { icon: 0, tone: 0 }} onChange={(badge) => onChange({ badge })} />} label={t('crew.name')}>
          <div className={styles.pick}><SavedField data-testid="crew-name" aria-label={t('crew.name')} placeholder={t('crew.name_placeholder')} value={crew.name} onSave={(name) => name.trim() && onChange({ name: name.trim() })} /></div>
        </Setting>
      </SettingGroup>
      <SettingGroup title={t('crew.lead')} hint={t('crew.lead_hint')}><SeatRow seat={leader} onChange={(seat) => onChange({ leader: seat })} /></SettingGroup>
      <SettingGroup title={t('crew.members')} hint={t('crew.permission_note')} action={<Button small icon="plus" onClick={add}>{t('crew.add_member')}</Button>}>
        {members.map((seat, at) => <SeatRow key={at} member seat={seat} onChange={(next) => setMember(at, next)} onRemove={() => remove(at)} />)}
        {members.length === 0 && <Setting label={<span className="dim">{t('crew.no_members')}</span>} />}
      </SettingGroup>
      {members.length > 0 && (
        <SettingGroup title={t('crew.together')}>
          <Setting label={t('crew.workplace')} hint={t(workplace === 'shared' ? 'crew.shared_hint' : 'crew.worktree_hint')}>
            <Segments label={t('crew.workplace')} value={workplace} onChange={(next) => onChange({ workplace: next })} items={[{ value: 'shared', label: t('crew.shared') }, { value: 'worktree', label: t('crew.own_worktree') }]} />
          </Setting>
          <Setting label={t('crew.max_parallel')} hint={t('crew.parallel_hint')}><Stepper name={t('crew.max_parallel')} value={limits.max_parallel} min={1} max={12} onChange={(max_parallel) => setLimits({ max_parallel })} /></Setting>
          <Setting label={t('crew.max_minutes')} hint={t('crew.minutes_hint')}><Stepper name={t('crew.max_minutes')} value={limits.max_minutes} min={10} max={600} step={10} show={(n) => t('crew.minutes', { n })} onChange={(max_minutes) => setLimits({ max_minutes })} /></Setting>
        </SettingGroup>
      )}
    </>
  )
}

/** Works as the leader does until something else is chosen. */
function newMember({ leader, members }: Crew): Seat {
  const taken = new Set(members.map(({ role }) => role.toLowerCase()))
  let n = members.length + 1
  while (taken.has(`member-${n}`)) n++
  return { ...leader, role: `member-${n}`, model: 'default', effort: 'default', permission: 'inherit', instructions: '' }
}

interface SeatRowProps {
  seat: Seat
  onChange: (seat: Seat) => void
  member?: boolean
  onRemove?: () => void
}

function SeatRow({ seat, onChange, member, onRemove }: SeatRowProps) {
  const { role, instructions: _, ...choice } = seat
  return (
    <div className={styles.seat} data-testid={`seat-${role}`}>
      <div className={styles.top}>
        {member
          ? <SavedField className={styles.role} aria-label={t('crew.role')} placeholder={t('crew.role_placeholder')} value={role} onSave={(next) => next.trim() && onChange({ ...seat, role: next.trim() })} />
          : <span className={styles.leads}><Icon name="star" size={14} />{t('crew.leads')}</span>}
        <div className={styles.pick}><AgentPicker member={member} value={choice} onChange={(next) => onChange({ ...seat, ...next })} /></div>
        {onRemove ? <IconButton icon="x" tip={t('crew.remove_member', { role })} onClick={onRemove} /> : <span className={styles.gap} />}
      </div>
      <SavedArea rows={1} maxRows={8} aria-label={t('crew.instructions_of', { role })} placeholder={t(member ? 'crew.member_does' : 'crew.leader_does')} value={instructionsOf(seat)} onSave={(next) => onChange({ ...seat, instructions: next.trim() })} />
    </div>
  )
}

function BadgePick({ badge, onChange }: { badge: Badge; onChange: (badge: Badge) => void }) {
  return (
    <Menu role="dialog" className={styles.badges} trigger={<button type="button" className={styles.badge} aria-label={t('crew.badge')} data-tip={t('crew.badge')}><CrewGlyph badge={badge} size={28} /></button>}>
      <MenuTitle>{t('crew.badge_icon')}</MenuTitle>
      <div role="radiogroup" aria-label={t('crew.badge_icon')} className={styles.icons}>
        {CREW_ICONS.map((name, icon) => <button key={name} type="button" role="radio" aria-checked={icon === badge.icon} aria-label={name} className={styles.icon} onClick={() => onChange({ ...badge, icon })}><CrewGlyph badge={{ icon, tone: badge.tone }} size={26} /></button>)}
      </div>
      <MenuTitle>{t('crew.badge_color')}</MenuTitle>
      <div role="radiogroup" aria-label={t('crew.badge_color')} className={styles.icons}>
        {CREW_COLORS.map((color, tone) => <button key={color} type="button" role="radio" aria-checked={tone === badge.tone} aria-label={color} className={styles.icon} onClick={() => onChange({ ...badge, tone })}><i style={{ background: color }} /></button>)}
      </div>
    </Menu>
  )
}
