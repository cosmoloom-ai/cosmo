import type { DistroInfo, MachineInfo, RemoteFolder, SshHost } from '../../shared/machines'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

/** Other computers to work on: SSH hosts and WSL distros. */
export const machinesFeature = ({ machines }: App) => ({
  call: {
    /** The hosts of `~/.ssh/config`. */
    hosts: (): SshHost[] => machines.hosts(),
    distros: (): Promise<DistroInfo[]> => machines.distros(),
    /** Its id. */
    add: (target: string, name: string): string => machines.add(target, name),
    addDistro: (name: string): string => machines.addDistro(name),
    rename: (id: string, name: string): void => machines.rename(id, name),
    setOn: (id: string, on: boolean): void => machines.setOn(id, on),
    remove: (id: string): void => machines.remove(id),

    check: (id: string): Promise<void> => machines.check(id),
    reconnect: (id: string): Promise<void> => machines.reconnect(id),
    folder: (id: string, path: string): Promise<RemoteFolder | null> => machines.folder(id, path),
    openFolder: (id: string, path: string): Promise<string> => machines.openFolder(id, path),
    /** In a workspace's terminals, or without one in the floating terminal; its id. */
    terminal: (id: string, root: string | null): string => machines.terminal(id, root),

    ports: (id: string): Promise<number[]> => machines.ports(id),
    /** The port here. */
    forward: (id: string, remote: number, local: number | null): Promise<number> => machines.forward(id, remote, local),
    startForward: (id: string, local: number): void => machines.startForward(id, local),
    stopForward: (local: number): void => machines.stopForward(local),
    removeForward: (id: string, local: number): void => machines.removeForward(id, local)
  },
  live: {
    /** `reach`: whoever looks wants to know which can be reached, so they are tried. */
    list: snapshot<{ reach: boolean }, MachineInfo[]>(() => machines.list(), ({ reach }, changed) => {
      if (reach) void machines.look()
      return machines.on('change', changed)
    })
  }
})
