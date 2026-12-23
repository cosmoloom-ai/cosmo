import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { CHANNEL, type CallResult, type Features, type Live, type WindowCommand } from '../../shared/ipc'
import { toCallError } from './live'

type Table<T> = Map<string, T>

let calling = 0
/** The window a call came from, by the id of its contents: to be asked before the call waits for anything. */
export const callingWindow = (): number => calling

function flatten<T>(features: Features, part: 'call' | 'live'): Table<T> {
  const table: Table<T> = new Map()
  for (const [feature, parts] of Object.entries(features)) {
    for (const [name, entry] of Object.entries(parts[part] ?? {})) table.set(`${feature}.${name}`, entry as T)
  }
  return table
}

/** Answers the windows. `trusted` tells our own pages from anything else that might get to run in a window. */
export function serveIpc(features: Features, trusted: (contents: WebContents) => boolean): void {
  const calls = flatten<(...args: unknown[]) => unknown>(features, 'call')
  const lives = flatten<Live<unknown, unknown, unknown>>(features, 'live')
  /** What each window follows: subscription id → how to stop. */
  const open = new Map<number, Map<number, () => void>>()

  const allowed = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => event.senderFrame !== null && event.senderFrame === event.sender.mainFrame && trusted(event.sender)

  ipcMain.handle(CHANNEL.call, async (event, name: string, args: unknown[]): Promise<CallResult> => {
    const call = allowed(event) ? calls.get(name) : undefined
    if (!call) return { error: { message: `no call ${name}`, kind: null, data: null } }
    // Errors travel as data: Electron would wrap their message.
    try {
      calling = event.sender.id
      return { ok: await call(...args) }
    } catch (error) {
      return { error: toCallError(error) }
    }
  })

  ipcMain.on(CHANNEL.open, (event, id: number, name: string, key: unknown) => {
    const live = allowed(event) ? lives.get(name) : undefined
    if (!live) return
    const { sender } = event
    const mine = open.get(sender.id) ?? follow(sender)
    mine.set(id, live.open(key, (update) => {
      if (!sender.isDestroyed()) sender.send(CHANNEL.update, id, update)
    }))
  })
  ipcMain.on(CHANNEL.close, (event, id: number) => {
    const mine = open.get(event.sender.id)
    mine?.get(id)?.()
    mine?.delete(id)
  })

  function follow(contents: WebContents): Map<number, () => void> {
    const mine = new Map<number, () => void>()
    const stopAll = (): void => {
      for (const stop of mine.values()) stop()
      mine.clear()
    }
    open.set(contents.id, mine)
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) stopAll()
    })
    contents.on('render-process-gone', stopAll)
    contents.once('destroyed', () => {
      stopAll()
      open.delete(contents.id)
    })
    return mine
  }
}

export function sendCommand(contents: WebContents, id: string, payload: unknown = null): void {
  const command: WindowCommand = { id, payload }
  contents.send(CHANNEL.command, command)
}
