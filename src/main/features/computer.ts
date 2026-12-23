import type { ComputerState, ComputerUsers } from '../../shared/computer'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { openAccessSettings } from '../system_access'

/** What is allowed in the system's settings changes without a word to anybody: asked for this often while the user looks. */
const ACCESS_MS = 2000

/** Agents that use other apps: who may, who does, and the stop. */
export const computerFeature = ({ computerUse }: App) => ({
  call: {
    allow: (session: string, on: boolean): void => computerUse.allow(session, on),
    stop: (): void => computerUse.stop(),
    openAccessSettings: (what: 'accessibility' | 'screen'): Promise<void> => openAccessSettings(what)
  },
  live: {
    state: snapshot<string, ComputerState>((session) => computerUse.state(session), (_session, changed) => computerUse.on('change', changed)),
    /** The same while its details are open, with what the system allows as it is now. */
    details: snapshot<string, ComputerState>((session) => computerUse.state(session), (_session, changed) => {
      const off = computerUse.on('change', changed)
      const clock = setInterval(changed, ACCESS_MS)
      return () => {
        off()
        clearInterval(clock)
      }
    }),
    users: snapshot<'all', ComputerUsers>(() => computerUse.now(), (_key, changed) => computerUse.on('change', changed))
  }
})
