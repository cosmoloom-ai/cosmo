import { Pane } from '../../../core/panes'
import type { ShellChoice } from '../../../core/term_settings'
import type { LayoutEdit, TerminalTab } from '../../../shared/terminals'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { activate } from './place'

export type Side = 'left' | 'right' | 'up' | 'down'
export interface Spot {
  beside: string
  axis: 'row' | 'column'
  before: boolean
}
export const sideOf = (beside: string, side: Side): Spot => ({ beside, axis: side === 'left' || side === 'right' ? 'row' : 'column', before: side === 'left' || side === 'up' })

/** The undo stays as long as the terminals can come back. */
const UNDO_MS = 11_000

export async function openTerminal(root: string, how: { folder?: string; shell?: ShellChoice; beside?: Spot | null } = {}): Promise<string | undefined> {
  const id = await attempt(() => api.terminals.open(root, how), t('term.failed'))
  if (id) activate(root, id)
  return id
}

/** Shows an agent's session among the terminals. */
export async function showSession(root: string, run: string, beside: Spot | null = null): Promise<void> {
  const id = await attempt(() => api.terminals.showSession(root, run, beside))
  if (id) activate(root, id)
}

/** Closes panes of one tab. They can be had again for a while. */
export async function closePanes(root: string, ids: readonly string[]): Promise<void> {
  const undo = await attempt(() => api.terminals.close(root, [...ids]))
  if (undo === null || undo === undefined) return
  const back = (): void => void attempt(async () => {
    await api.terminals.undo(undo)
    activate(root, ids[0]!)
  })
  toast({ id: `closed ${root}`, title: ids.length > 1 ? t('term.closed_n', { n: ids.length }) : t('term.closed'), stay: UNDO_MS, actions: [{ label: t('common.undo'), run: back }] })
}
export async function closeOthers(root: string, tabs: readonly TerminalTab[], keep: TerminalTab): Promise<void> {
  for (const tab of tabs) if (tab !== keep && !tab.pinned) await closePanes(root, Pane.terminals(tab))
}

export const arrange = (root: string, id: string, edit: LayoutEdit): void => void attempt(() => api.terminals.arrange(root, id, edit))
export const movePane = (root: string, id: string, to: Spot | null): Promise<void> => attempt(async () => {
  await api.terminals.movePane(root, id, to)
  activate(root, id)
}).then(() => {})

/** A name for a tab of one pane is the pane's; an empty one takes the name away. */
export async function renameTab(root: string, tab: TerminalTab, name: string): Promise<void> {
  const [lead, ...more] = Pane.terminals(tab)
  const given = name.trim() || null
  await attempt(async () => {
    if (more.length === 0 && !lead!.startsWith('run:')) {
      await api.terminals.rename(root, lead!, given)
      if (tab.name) await api.terminals.dress(root, lead!, { name: null })
    } else await api.terminals.dress(root, lead!, { name: given })
  })
}
