import { ANYONE, type Member, type MemberSeat, MOST_AT_ONCE, MOST_ROUNDS, type Team as Shape } from '../shared/teams'
import { newId } from './model'
import { AgentKind, Effort } from './providers'
import { bool, count, fields, list, num, str } from './util/fields'

export { ANYONE, type Member } from '../shared/teams'
export type Team = Shape

/** How a new team starts. */
const AT_ONCE = 3
const ROUNDS = 1
/** Sessions that one agent without a team handed work to are in a turn at the same time. */
const WITHOUT_TEAM = 6

const within = (n: number, least: number, most: number): number => Math.min(most, Math.max(least, Math.round(n)))

function seatFrom(raw: unknown): MemberSeat | null {
  if (!raw) return null
  const f = fields(raw)
  return { agent: AgentKind.from(f.agent), model: str(f.model, 'default'), effort: Effort.from(f.effort) }
}

function memberFrom(raw: unknown): Member {
  const f = fields(raw)
  return { role: str(f.role, ''), does: str(f.does, ''), seat: seatFrom(f.seat), looks: bool(f.looks, false), worktree: bool(f.worktree, false), max_tokens: count(f.max_tokens) }
}

export const Team = {
  from(raw: unknown): Team {
    const f = fields(raw)
    return {
      id: str(f.id, '') || newId('team'),
      name: str(f.name, ''),
      at_once: within(num(f.at_once, AT_ONCE), 1, MOST_AT_ONCE),
      rounds: within(num(f.rounds, ROUNDS), 0, MOST_ROUNDS),
      members: list(f.members, memberFrom).filter(({ role }) => role.trim() !== '')
    }
  },

  /** The team a session works with; null: it has none, or that one was deleted. */
  find: (teams: readonly Team[], id: string | null): Team | null => teams.find((team) => team.id === id) ?? null,

  /** The id of the team somebody names, by its name too; throws which there are. */
  named(teams: readonly Team[], word: string): string {
    const name = word.trim().toLowerCase()
    const id = name === ANYONE ? ANYONE : teams.find((team) => team.id === word.trim() || team.name.toLowerCase() === name)?.id
    if (id !== undefined) return id
    throw new Error(`No team \`${word}\`. There is ${[ANYONE, ...teams.map((team) => team.name)].join(', ')}.`)
  },

  /** Whether the session is to divide its work. */
  splits: (teams: readonly Team[], id: string | null): boolean => id === ANYONE || Team.find(teams, id) !== null,

  /** How many work at the same time for a session with team `id`. */
  atOnce: (teams: readonly Team[], id: string | null): number => Team.find(teams, id)?.at_once ?? WITHOUT_TEAM,

  /** Throws what the lead did wrong, in words it can act on. */
  member(team: Team | null, role: string): Member {
    const word = role.trim().toLowerCase()
    const found = team?.members.find((member) => member.role.toLowerCase() === word)
    if (found) return found
    const known = team?.members.map((member) => member.role) ?? []
    throw new Error(known.length > 0 ? `No \`${role}\` in this team. It has ${known.join(', ')}.` : 'There is no team here: leave out `to`.')
  }
}
