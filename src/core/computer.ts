import path from 'node:path'
import { Control } from './computer/control'
import type { Desktop, System } from './computer/desktop'
import { linuxDesktop } from './computer/linux'
import { macDesktop } from './computer/mac'
import { readParams } from './computer/params'
import { windowsDesktop } from './computer/windows'
import { configDir } from './config/dir'
import { MethodError } from './control_messages'
import { readJson, updateJson } from './store'
import { fields, strs } from './util/fields'

/**
 * `cosmo computer`: an agent reads the window of a desktop app as a tree of numbered elements (and a picture), acts on one
 * by its number, and gets the lines that changed. Numbers belong to the last `get-app-state` of the window: an action that
 * would hit something else is refused. Actions go through the accessibility API, without the user's pointer and keyboard; what
 * needs those is refused while the window is not in front, and shortcuts that end the user's work always, unless asked for.
 *
 * Only a session for which the user turned on **Allow computer use** may do any of it: whoever takes the calls asks
 * `sessionAllowed` first.
 */

export const COMMANDS = [
  'permissions', 'capabilities', 'list-apps', 'list-windows', 'get-app-state', 'click', 'set-value', 'type-text', 'press-key', 'hotkey', 'scroll',
  'perform-secondary-action', 'wait'
] as const

const DESKTOPS: Partial<Record<string, () => Desktop>> = { win32: () => windowsDesktop, darwin: () => macDesktop(), linux: () => linuxDesktop() }

/** The one of this computer; null: agents can use no other apps here. A test never sees that of whoever runs it, only the one it names. */
function desktopHere(): Desktop | null {
  const platform = process.env.COSMO_TEST ? process.env.COSMO_TEST_DESKTOP : process.platform
  return DESKTOPS[platform ?? '']?.() ?? null
}

/** Ends with `stopNow`: what was begun before, or waits for its turn, does nothing more. */
interface Session {
  control: Control
  end: () => void
}
let session: Session | null = null

function begin(desktop: Desktop): Session {
  let isOver = false
  const watched = new Proxy(desktop, {
    get(target, name: keyof Desktop) {
      const part = target[name]
      if (typeof part !== 'function') return part
      return (...args: never[]): unknown =>
        isOver ? Promise.reject(new MethodError('stopped_by_user', 'the user stopped computer use')) : (part as (...args: never[]) => unknown)(...args)
    }
  })
  const end = (): void => {
    isOver = true
    desktop.stop()
  }
  return { control: new Control(watched), end }
}

/** Breaks off what runs, in the middle of a click or a word, and all that waits. */
export function stopNow(): void {
  session?.end()
  session = null
}

/** Agents can use other apps here. */
export const supported = (): boolean => desktopHere() !== null

/** Run one command. Throws `MethodError`. */
export async function execute(command: string, params: unknown): Promise<object> {
  const p = readParams(params)
  if (command === 'capabilities') return capabilities()
  if (!(COMMANDS as readonly string[]).includes(command)) throw new MethodError('unknown_command', `unknown \`cosmo computer ${command}\``)
  const desktop = desktopHere()
  if (command === 'permissions') return desktop ? desktop.permissions() : { accessibility: 'unsupported', screenRecording: 'unsupported', missing: ['platform'], message: UNSUPPORTED }
  if (!desktop) throw new MethodError('unsupported_platform', UNSUPPORTED)
  session ??= begin(desktop)
  return session.control.run(command, p)
}

const UNSUPPORTED = 'computer use works on Windows, macOS and Linux'
const PROVIDERS: Record<System, string> = { windows: 'uia', macos: 'ax', linux: 'atspi' }

export function capabilities(): object {
  const system = desktopHere()?.system
  const yes = system !== undefined
  return {
    platform: system ?? process.platform,
    provider: system ? PROVIDERS[system] : 'none',
    supported: yes,
    supports: {
      apps: { list: yes, launch: false },
      windows: { list: yes },
      observation: { tree: yes, screenshot: yes, disabledState: yes, query: yes },
      actions: {
        click: yes, setValue: yes, typeText: yes, pressKey: yes, hotkey: yes, scroll: yes, secondaryAction: yes, wait: yes, drag: false, pasteText: false
      }
    }
  }
}

// Which sessions may.

const allowedFile = (): string => path.join(configDir(), 'computer-use.json')
const readAllowed = (raw: unknown): { sessions: string[] } => ({ sessions: strs(fields(raw).sessions) })

/** Whether the user turned on Allow computer use for this session. Read from the file each time: one that was taken back is gone at once. */
export const sessionAllowed = (runId: string): boolean => runId !== '' && readJson(allowedFile(), readAllowed).sessions.includes(runId)

export function setSessionAllowed(runId: string, on: boolean): void {
  updateJson(allowedFile(), readAllowed, (all) => {
    all.sessions = [...all.sessions.filter((id) => id !== runId), ...(on ? [runId] : [])]
  })
}
