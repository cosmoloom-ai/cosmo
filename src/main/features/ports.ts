import type { PortList } from '../../shared/ports'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

/** What the programs of this computer listen on, and stopping them. */
export const portsFeature = ({ ports, machines }: App) => ({
  call: {
    lookAgain: (): Promise<void> => ports.look(),
    /** False: it was asked to end and is still there; `force` ends it. */
    stop: (key: string, force: boolean): Promise<boolean> => ports.stop(key, force)
  },
  live: {
    list: snapshot<'all', PortList>(() => ports.list(), (_key, changed) => ports.follow(changed, true)),
    /** What the user may not know of: servers left behind, and forwards that ended by themselves. */
    trouble: snapshot<'all', { left: number; broken: number }>(() => ({ left: ports.left().length, broken: machines.broken() }), (_key, changed) => {
      const stops = [ports.follow(changed, false), machines.on('change', changed)]
      return () => stops.forEach((stop) => stop())
    })
  }
})
