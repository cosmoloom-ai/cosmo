import path from 'node:path'
import { Control } from './computer/control'
import { type Desktop, stopDesktop, windowsDesktop } from './computer/desktop'
import { readParams } from './computer/params'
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

/** Ends with `stopNow`: what was begun before, or waits for its turn, does nothing more. */
interface Session {
  control: Control
  end: () => void
}
let session: Session | null = null

function begin(): Session {
  let isOver = false
  const desktop = new Proxy(windowsDesktop, {
    get: (target, name: keyof Desktop) => (...args: never[]): unknown => {
      if (isOver) return Promise.reject(new MethodError('stopped_by_user', 'the user stopped computer use'))
      return (target[name] as (...args: never[]) => unknown)(...args)
    }
  })
  return { control: new Control(desktop), end: () => (isOver = true) }
}

/** Breaks off what runs, in the middle of a click or a word, and all that waits. */
export function stopNow(): void {
  session?.end()
  session = null
  stopDesktop()
}

/** Agents can use other apps here. Tests look at it on every system, with a stand-in for PowerShell. */
export const supported = (): boolean => process.platform === 'win32' || (Boolean(process.env.COSMO_TEST) && process.env.COSMO_TEST_DESKTOP === 'windows')

/** Run one command. Throws `MethodError`. */
export async function execute(command: string, params: unknown): Promise<object> {
  const p = readParams(params)
  if (command === 'capabilities') return capabilities()
  if (command === 'permissions') return permissions()
  if (!(COMMANDS as readonly string[]).includes(command)) throw new MethodError('unknown_command', `unknown \`cosmo computer ${command}\``)
  if (!supported()) throw new MethodError('unsupported_platform', unsupported())
  session ??= begin()
  return session.control.run(command, p)
}

const unsupported = (): string =>
  process.platform === 'darwin'
    ? 'computer use on macOS needs the Accessibility (AX) API, which Cosmo does not drive yet; it works on Windows'
    : 'computer use on Linux needs AT-SPI, which Cosmo does not drive yet; it works on Windows'

export function capabilities(): object {
  const yes = supported()
  return {
    platform: yes ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform,
    provider: yes ? 'uia' : 'none',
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

export function permissions(): object {
  if (process.platform === 'win32') return { accessibility: 'granted', screenRecording: 'not_required', missing: [] }
  return { accessibility: 'unsupported', screenRecording: 'unsupported', missing: ['platform'], message: unsupported() }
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
