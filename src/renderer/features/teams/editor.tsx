import { type Member, MOST_AT_ONCE, MOST_ROUNDS, type Team } from '../../../shared/teams'
import { Button, IconButton } from '../../kit/button'
import { CheckBox } from '../../kit/choice'
import { SavedArea, SavedField, Setting, SettingGroup, Stepper } from '../../kit/setting'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { AgentPicker } from '../agents/picker'
import { startChoice, useAgents } from '../agents/agents'
import { TokenLimit } from './token_limit'
import { changeTeam, withMember } from './teams'
import styles from './teams.module.css'

/** A team's name, its members and how they work together. Everything is saved as it is changed. */
export function TeamEditor({ team }: { team: Team }) {
  const { id, members } = team
  const set = (change: Partial<Team>): void => changeTeam(id, (now) => ({ ...now, ...change }))
  const setMembers = (change: (members: Member[]) => Member[]): void => changeTeam(id, (now) => ({ ...now, members: change(now.members) }))
  const remove = (at: number): void => {
    const gone = members[at]!
    setMembers((now) => now.toSpliced(at, 1))
    toast({ id: 'team-member', title: t('team.removed', { role: gone.role }), actions: [{ label: t('common.undo'), run: () => setMembers((now) => now.toSpliced(at, 0, gone)) }] })
  }
  return (
    <>
      <SettingGroup>
        <Setting label={t('team.name')}><SavedField style={{ width: 240 }} data-testid="team-name" aria-label={t('team.name')} value={team.name} onSave={(name) => name.trim() && set({ name: name.trim() })} /></Setting>
      </SettingGroup>
      <SettingGroup title={t('team.members')} hint={t('team.members_hint')} action={<Button small icon="plus" onClick={() => changeTeam(id, withMember)}>{t('team.add')}</Button>}>
        {members.map((member, at) => <MemberRow key={at} member={member} onChange={(change) => setMembers((now) => now.with(at, { ...now[at]!, ...change }))} onRemove={() => remove(at)} />)}
        {members.length === 0 && <Setting label={<span className="dim">{t('team.no_members')}</span>} />}
      </SettingGroup>
      <SettingGroup title={t('team.together')}>
        <Setting label={t('team.at_once')} hint={t('team.at_once_hint')}><Stepper name={t('team.at_once')} value={team.at_once} min={1} max={MOST_AT_ONCE} onChange={(at_once) => set({ at_once })} /></Setting>
        {members.some(({ looks }) => looks) && <Setting label={t('team.rounds')} hint={t('team.rounds_hint')}><Stepper name={t('team.rounds')} value={team.rounds} min={0} max={MOST_ROUNDS} onChange={(rounds) => set({ rounds })} /></Setting>}
      </SettingGroup>
    </>
  )
}

function MemberRow({ member, onChange, onRemove }: { member: Member; onChange: (change: Partial<Member>) => void; onRemove: () => void }) {
  const list = useAgents()
  const { role, does, seat, looks, worktree, max_tokens } = member
  const usual = list?.agents.find(({ id }) => id === list.default_agent)
  // What the window shows once the user leaves "Like the lead".
  const choice = { ...(usual ? startChoice(usual) : { agent: 'claude_code' as const, model: 'default', effort: 'default' as const, permission: 'inherit' as const }), ...seat }
  return (
    <div className={styles.member} data-testid={`member-${role}`}>
      <div className={styles.top}>
        <SavedField className={styles.role} aria-label={t('team.role')} placeholder={t('team.role')} value={role} onSave={(next) => next.trim() && onChange({ role: next.trim() })} />
        <div className={styles.pick}>
          <AgentPicker value={choice} onChange={({ agent, model, effort }) => onChange({ seat: { agent, model, effort } })} like={{ on: seat === null, label: t('team.like_lead'), hint: t('team.like_lead_hint'), onPick: () => onChange({ seat: null }) }} />
        </div>
        <IconButton icon="x" tip={t('team.remove', { role })} onClick={onRemove} />
      </div>
      <SavedArea rows={1} maxRows={8} aria-label={t('team.does_of', { role })} placeholder={t('team.does')} value={does} onSave={(next) => onChange({ does: next.trim() })} />
      <div className={styles.ways}>
        <CheckBox on={looks} onChange={(on) => onChange({ looks: on, worktree: worktree && !on })}>{t('team.looks')}</CheckBox>
        <CheckBox on={worktree} disabled={looks} onChange={(on) => onChange({ worktree: on })}>{t('team.own_worktree')}</CheckBox>
        <TokenLimit bare name={t('team.tokens_of', { role })} none={t('team.tokens_usual')} value={max_tokens} onChange={(next) => onChange({ max_tokens: next })} />
      </div>
    </div>
  )
}
