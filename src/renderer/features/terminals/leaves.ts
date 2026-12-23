import { specOf } from '../../../core/providers/catalog'
import type { AgentKind } from '../../../core/providers/types'
import { paneSession } from '../../../core/panes'
import type { TerminalInfo, TerminalTab } from '../../../shared/terminals'
import type { Work, WorkStatus } from '../../../shared/work'
import { t } from '../../lib/i18n'
import { lastIn } from './place'

/** What a pane shows, for its tab, its head and lists. */
export interface Leaf {
  id: string
  name: string
  /** Its folder, or what its agent does; empty: nothing to add. */
  detail: string
  agent: { kind: AgentKind | null; label: string; status: WorkStatus; message: string | null } | null
  /** Set for a terminal. */
  shell: TerminalInfo | null
  /** Set for an agent's session. */
  work: Work | null
}

/** Describes a pane by its id. */
export function leafOf(id: string, terminals: readonly TerminalInfo[], work: readonly Work[]): Leaf {
  const run = paneSession(id)
  if (run !== null) {
    const session = work.find((one) => one.id === run) ?? null
    return {
      id, name: session?.title ?? '…', detail: session?.branch ?? '', shell: null, work: session,
      agent: session && { kind: session.agent, label: specOf(session.agent).name, status: session.status, message: null }
    }
  }
  const shell = terminals.find((terminal) => terminal.id === id) ?? null
  return { id, name: shell ? nameOf(shell) : '…', detail: shell?.place ?? '', agent: shell?.agent ?? null, shell, work: null }
}

export const nameOf = ({ name, agent, title, n }: TerminalInfo): string => name ?? agent?.label ?? (title || `${t('term.name')} ${n}`)

/** What a tab says: the user's name for it, or that of the pane used last. */
export const tabName = (tab: TerminalTab, recent: readonly string[], leaf: (id: string) => Leaf): string => tab.name ?? leaf(lastIn(tab, recent)).name
