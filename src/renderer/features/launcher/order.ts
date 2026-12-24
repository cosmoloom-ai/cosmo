import type { LaunchPlace } from '../../../shared/launch'
import type { Prefs } from '../../../shared/prefs'
import type { LaunchOptions } from '../../lib/nav'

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
export function firstWho(options: LaunchOptions, last: readonly string[], { agents, usual }: { agents: readonly string[]; usual: string }): string[] {
  if (options.agent && agents.includes(options.agent)) return [options.agent]
  const together = options.cwd ? [] : last.filter((id) => agents.includes(id))
  if (together.length > 1) return together
  const one = agents.includes(usual) ? usual : agents[0]
  return one === undefined ? [] : [one]
}

/** One more agent beside the others, or one less; the last one stays. */
export function withAgent(agents: readonly string[], id: string): readonly string[] {
  if (!agents.includes(id)) return [...agents, id]
  return agents.length > 1 ? agents.filter((other) => other !== id) : agents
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
