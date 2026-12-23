import type { LaunchPlace } from '../../../shared/launch'
import type { Prefs } from '../../../shared/prefs'
import type { LaunchOptions } from '../../lib/nav'

/** Who works on it: agents side by side by their ids, or a crew. */
export interface Who {
  agents: string[]
  /** Its agents are then the crew's. */
  crew: string | null
}

const TITLE = 80

/** A task is called what its first line says. */
export function titleOf(text: string): string {
  const line = text.split('\n').map((each) => each.trim()).find(Boolean) ?? ''
  if (line.length <= TITLE) return line
  const cut = line.slice(0, TITLE)
  const word = cut.lastIndexOf(' ')
  return `${cut.slice(0, word > TITLE / 2 ? word : TITLE).trimEnd()}…`
}

/** Who was chosen last, as far as they are still there; else the default agent, else any. */
export function firstWho(options: LaunchOptions, last: readonly string[], here: { agents: readonly string[]; crews: readonly string[]; usual: string }): Who {
  const { agents, crews, usual } = here
  const crew = options.crew ?? (options.agent || options.session ? undefined : last[0]?.startsWith('crew ') ? last[0].slice(5) : undefined)
  if (crew !== undefined && crews.includes(crew)) return { agents: [], crew }
  if (options.agent && agents.includes(options.agent)) return { agents: [options.agent], crew: null }
  const together = options.session || options.cwd ? [] : last.filter((id) => agents.includes(id))
  if (together.length > 1) return { agents: together, crew: null }
  const one = agents.includes(usual) ? usual : agents[0]
  return { agents: one === undefined ? [] : [one], crew: null }
}

/** One more agent beside the others, or one less; the last one stays. */
export function withAgent({ agents }: Who, id: string): Who {
  if (!agents.includes(id)) return { agents: [...agents, id], crew: null }
  return { agents: agents.length > 1 ? agents.filter((other) => other !== id) : agents, crew: null }
}

export const firstPlace = ({ cwd, source }: LaunchOptions, root: string, { new_worktree }: Pick<Prefs, 'new_worktree'>): LaunchPlace =>
  source?.place ? source.place : cwd && cwd !== root ? { kind: 'tree', path: cwd } : cwd || !new_worktree ? { kind: 'here' } : { kind: 'new', base: null }

/** The cards in view: those chosen are always among them, the others behind More. */
export function cardsOf<T>(all: readonly T[], isOn: (one: T) => boolean, room: number): { shown: T[]; more: T[] } {
  if (all.length <= room) return { shown: [...all], more: [] }
  // More takes a card's place.
  const first = all.slice(0, room - 1)
  const late = all.slice(room - 1).filter(isOn)
  const shown = [...first.filter((one, i) => isOn(one) || i < room - 1 - late.length), ...late]
  return { shown, more: all.filter((one) => !shown.includes(one)) }
}
