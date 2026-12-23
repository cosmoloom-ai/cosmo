import { type Dir, Pane } from '../../../core/panes'
import type { TerminalTab } from '../../../shared/terminals'
import { useCommand } from '../../lib/commands'
import { arrange, closePanes, openTerminal, sideOf } from './actions'
import { activate, lastIn, setZoomed, stepTab } from './place'
import type { Terminals } from './use_terminals'

const DIRS: [Dir, 'Left' | 'Right' | 'Up' | 'Down'][] = [['left', 'Left'], ['right', 'Right'], ['up', 'Up'], ['down', 'Down']]

/** The keys of the panes and tabs. `here`: whether they are meant for these terminals; else they go on to others. */
export function useTerminalCommands(root: string, { tabs, tab, active, zoomed, recent }: Terminals, here: () => boolean, onRename: () => void): void {
  const on = (run: (active: string, tab: TerminalTab) => unknown) => () => (active && tab && here() ? run(active, tab) : false)
  const split = (side: 'right' | 'down') => on((id) => void openTerminal(root, { beside: sideOf(id, side) }))
  useCommand('pane.splitRight', split('right'))
  useCommand('pane.splitDown', split('down'))
  useCommand('pane.close', on((id) => void closePanes(root, [id])))
  useCommand('pane.zoom', on((id, { node }) => ('split' in node ? setZoomed(root, id, !zoomed) : false)))
  useCommand('pane.rename', on(onRename))
  const focusTo = (dir: Dir) => on((id, layout) => {
    const next = Pane.neighbor(layout, id, dir)
    if (!next) return false
    if (zoomed) setZoomed(root, zoomed, false)
    activate(root, next)
  })
  const swap = (dir: Dir) => on((id, layout) => {
    const other = Pane.neighbor(layout, id, dir)
    if (other) arrange(root, id, { kind: 'swap', with: other })
  })
  const resize = (dir: Dir) => on((id) => arrange(root, id, { kind: 'resize', dir }))
  for (const [dir, Name] of DIRS) {
    // The list never changes, so these are the same hooks in the same order each time.
    /* eslint-disable react-hooks/rules-of-hooks */
    useCommand(`pane.focus${Name}`, focusTo(dir))
    useCommand(`pane.swap${Name}`, swap(dir))
    useCommand(`pane.resize${Name}`, resize(dir))
    /* eslint-enable react-hooks/rules-of-hooks */
  }
  const cycle = (forward: boolean) => on((id, layout) => {
    const next = Pane.cycle(layout, id, forward)
    if (next) activate(root, next)
  })
  useCommand('pane.next', cycle(true))
  useCommand('pane.previous', cycle(false))

  const step = (by: 1 | -1) => on((id) => {
    const next = stepTab(tabs, id, by)
    if (next) activate(root, lastIn(next, recent))
  })
  useCommand('tab.next', step(1))
  useCommand('tab.previous', step(-1))
  useCommand('tab.close', on((_, layout) => void closePanes(root, Pane.terminals(layout))))
}
