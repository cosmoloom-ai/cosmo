import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { CHANNEL, type CallResult, type LiveUpdate, type WindowCommand } from '../shared/ipc'

let last = 0
const readers = new Map<number, (update: LiveUpdate<unknown, unknown>) => void>()
ipcRenderer.on(CHANNEL.update, (_event, id: number, update: LiveUpdate<unknown, unknown>) => readers.get(id)?.(update))

const bridge = {
  platform: process.platform,
  call: (name: string, args: unknown[]): Promise<CallResult> => ipcRenderer.invoke(CHANNEL.call, name, args),
  open(name: string, key: unknown, onUpdate: (update: LiveUpdate<unknown, unknown>) => void): () => void {
    const id = ++last
    readers.set(id, onUpdate)
    ipcRenderer.send(CHANNEL.open, id, name, key)
    return () => {
      readers.delete(id)
      ipcRenderer.send(CHANNEL.close, id)
    }
  },
  onCommand(run: (command: WindowCommand) => void): () => void {
    const listener = (_event: unknown, command: WindowCommand): void => run(command)
    ipcRenderer.on(CHANNEL.command, listener)
    return () => ipcRenderer.removeListener(CHANNEL.command, listener)
  },
  /** The path of a file dropped on the window. */
  pathOf: (file: File): string => webUtils.getPathForFile(file)
}
export type Bridge = typeof bridge
contextBridge.exposeInMainWorld('cosmo', bridge)
