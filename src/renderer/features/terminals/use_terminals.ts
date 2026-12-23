import { useEffect, useRef } from 'react'
import { Pane, paneSession } from '../../../core/panes'
import { FLOATING, type TerminalList, type TerminalTab } from '../../../shared/terminals'
import { api, live, useLive } from '../../lib/ipc'
import { useWork } from '../work/work'
import { type Leaf, leafOf } from './leaves'
import { activate, activeOf, afterClose, currentLook, tabOf, useLook } from './place'

const NONE: TerminalList = { tabs: [], terminals: [] }

export interface Terminals {
  /** False until it is known what there is. */
  known: boolean
  tabs: readonly TerminalTab[]
  recent: readonly string[]
  /** The pane the user works in, and the tab it is in. */
  active: string | null
  tab: TerminalTab | null
  zoomed: string | null
  focus: number
  leaf: (id: string) => Leaf
}

/** The terminals of a workspace (or the floating ones) and what the user looks at. `shown`: they are on screen here. */
export function useTerminals(root: string, shown: boolean): Terminals {
  const list = useLive(live.terminals.list, root)
  const work = useWork() ?? []
  const { recent, zoomed, focus } = useLook(root)
  const { tabs, terminals } = list ?? NONE
  const active = activeOf(tabs, recent)
  const tab = active === null ? null : (tabOf(tabs, active) ?? null)

  // When the active one went, the user goes on beside it, not wherever they were before.
  const before = useRef(tabs)
  useEffect(() => {
    const [was, last] = [before.current, currentLook(root).recent[0]]
    before.current = tabs
    if (!last || tabOf(tabs, last) || !tabOf(was, last)) return
    const next = afterClose(was, tabs, last, recent)
    if (next) activate(root, next)
  }, [tabs, root, recent])

  // Who is looked at rings no bell and sends no notice.
  useEffect(() => {
    if (!shown) return
    const run = active === null ? null : paneSession(active)
    void api.terminals.look(root, active)
    if (run !== null && root !== FLOATING) void api.sessions.look({ root, id: run })
    return () => {
      void api.terminals.look(root, null)
      if (run !== null) void api.sessions.look(null)
    }
  }, [root, active, shown])

  const filling = tab && Pane.terminals(tab).find((id) => zoomed.includes(id)) || null
  return {
    known: list !== undefined, tabs, recent, active, tab, zoomed: tab && Pane.terminals(tab).length > 1 ? filling : null, focus,
    leaf: (id) => leafOf(id, terminals, work)
  }
}
