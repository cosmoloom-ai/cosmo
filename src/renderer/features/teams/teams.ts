import { ANYONE, type Member, type Team, type TeamTemplate } from '../../../shared/teams'
import { t } from '../../lib/i18n'
import { currentApp, setApp, useAppSettings } from '../settings/values'

/** The user's teams; `undefined` until they are known. */
export const useTeams = (): Team[] | undefined => useAppSettings()?.teams

export const nameOf = ({ name }: Team): string => name || t('team.unnamed')

/** The names of its members, for a line under its own. */
export const membersText = ({ members }: Pick<Team, 'members'>): string => members.map(({ role }) => role).join(' · ') || t('team.no_members')

/** What a session with `team` does with its work. A team that was deleted leaves it working alone. */
export function teamText(teams: readonly Team[] | undefined, team: string | null): string {
  if (team === ANYONE) return t('team.split')
  const found = teams?.find(({ id }) => id === team)
  return found ? nameOf(found) : t('team.alone')
}

const newMember = (role: string, does = '', looks = false): Member => ({ role, does, seat: null, looks, worktree: false, max_tokens: 0 })

/** A name nobody in the team has. */
export function freeRole({ members }: Team): string {
  const taken = new Set(members.map(({ role }) => role.toLowerCase()))
  let n = members.length + 1
  while (taken.has(t('team.member_n', { n }).toLowerCase())) n++
  return t('team.member_n', { n })
}

export const withMember = (team: Team): Team => ({ ...team, members: [...team.members, newMember(freeRole(team))] })

/** A team as the template has it, in the user's language: what is written there is what its agents read. */
export function teamFrom(template: TeamTemplate | null): Team {
  const id = `team-${crypto.randomUUID().slice(0, 8)}`
  if (template === null) return withMember({ id, name: t('team.new'), at_once: 3, rounds: 1, members: [] })
  const key = `team.tpl.${template.id}`
  return { id, name: t(key), at_once: 3, rounds: 1, members: template.members.map(({ role, looks }) => newMember(role, t(`${key}.${role}`), looks)) }
}

export const saveTeams = (teams: Team[]): void => setApp({ teams })
export function changeTeam(id: string, change: (team: Team) => Team): void {
  const teams = currentApp()?.teams
  if (teams) saveTeams(teams.map((team) => (team.id === id ? change(team) : team)))
}
