import { StatusDot } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { goTo, goToPlace, usePage } from '../../lib/nav'
import { usePrefs } from '../../lib/prefs'
import { FloatingButton, FloatingTerminal, toggleFloating } from './floating'

/** What of the terminals is there on every page: their commands, and the floating one. */
export function TerminalLayer({ root }: { root: string | null }) {
  const show = (shell: string | null | undefined): void => { if (shell && root) goTo({ place: 'terminals', shell }, root) }
  const isOpen = root !== null
  const { place } = usePage()
  useCommand('terminal.new', () => void attempt(() => api.terminals.open(root!)).then(show), isOpen)
  useCommand('terminal.floating', toggleFloating)
  useCommand('tabs.open', () => goToPlace('terminals'), isOpen)
  // On the page of a task it is the one beside the talk.
  useCommand('browser.toggle', () => goToPlace('browser'), isOpen && place !== 'task')
  // A command of the user's own can be run again and again: each time in a new terminal.
  useCommand('custom.run', (index) => void attempt(() => api.terminals.runKey(root!, index as number)).then(show), isOpen)
  const hidden = usePrefs((prefs) => prefs.sidebar.hidden)
  return <>{(hidden || !isOpen) && <FloatingButton pill />}<FloatingTerminal /></>
}

/** On the place "Terminals": an agent the user started in one of them waits. */
export function TerminalsMark({ root }: { root: string }) {
  const waits = useLive(live.terminals.list, root)?.terminals.some(({ agent }) => agent?.status === 'waiting')
  return waits ? <span style={{ marginLeft: 'auto' }}><StatusDot status="waiting" label={t('term.needs_you')} /></span> : null
}
