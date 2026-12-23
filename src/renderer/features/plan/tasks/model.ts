import type { TaskInfo, TaskStatus } from '../../../../shared/tasks'
import { flat, type Work } from '../../../../shared/work'

export const COLUMNS: readonly TaskStatus[] = ['todo', 'doing', 'review', 'done']

export interface Filter {
  text: string
  /** Only tasks of this crew (`crew:<id>`) or agent (`agent:<kind>`), or of nobody in particular (`none`). */
  owner: string | null
  requirement: string | null
  /** Only those that could start now. */
  ready: boolean
}
export const NO_FILTER: Filter = { text: '', owner: null, requirement: null, ready: false }
export const isFiltering = ({ text, owner, requirement, ready }: Filter): boolean => Boolean(text.trim() || owner || requirement || ready)

export const ownerOf = ({ crew, agent }: TaskInfo): string => (crew ? `crew:${crew}` : agent ? `agent:${agent.agent}` : 'none')

export function matches(task: TaskInfo, { text, owner, requirement, ready }: Filter): boolean {
  if (owner && ownerOf(task) !== owner) return false
  if (requirement && !task.requirements.includes(requirement)) return false
  if (ready && (task.status !== 'todo' || task.waits.length > 0)) return false
  const words = text.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const holds = `${task.title} ${task.detail} ${task.requirements.join(' ')}`.toLocaleLowerCase()
  return words.every((word) => holds.includes(word))
}

/** The session that works on a task, or worked on it last. */
export function workOf(task: string, runs: Readonly<Record<string, string[]>>, byId: ReadonlyMap<string, Work>): Work | null {
  for (const id of runs[task] ?? []) {
    const work = byId.get(id)
    if (work) return work
  }
  return null
}

export const indexOf = (work: readonly Work[], root: string): Map<string, Work> => new Map(flat(work).filter((one) => one.root === root).map((one) => [one.id, one]))

/** Can an agent be started on it: nobody works on it, and it is not done. */
export const canStart = (task: TaskInfo, work: Work | null): boolean => task.status !== 'done' && !work?.live

/** The task the keyboard goes to from `from`: up and down in a column, left and right to the nearest column with tasks. */
export function neighbour(columns: readonly (readonly { id: string }[])[], from: string | null, key: string): string | null {
  const at = columns.findIndex((tasks) => tasks.some(({ id }) => id === from))
  if (at < 0) return columns.find((tasks) => tasks.length > 0)?.[0]?.id ?? null
  const row = columns[at]!.findIndex(({ id }) => id === from)
  if (key === 'ArrowDown' || key === 'ArrowUp') return columns[at]![row + (key === 'ArrowDown' ? 1 : -1)]?.id ?? null
  const step = key === 'ArrowRight' ? 1 : -1
  for (let next = at + step; next >= 0 && next < columns.length; next += step) {
    const cards = columns[next]!
    if (cards.length) return cards[Math.min(row, cards.length - 1)]!.id
  }
  return null
}
