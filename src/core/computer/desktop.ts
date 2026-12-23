import { MethodError } from '../control_messages'
import { PowerShell, PowerShellError, quote } from '../powershell'
import { resourceText } from '../resources_dir'
import type { Stroke } from './keys'
import type { RawNode } from './tree'

/** A top-level window of an app. */
export interface Window {
  id: number
  pid: number
  title: string
  /** The app's program. */
  path: string
  /** On the screen, in pixels. */
  left: number
  top: number
  right: number
  bottom: number
  minimized: boolean
}

/** One thing to do with an element. `open`: expand or, when open, collapse; `default`: an old control's own action. */
export type Act = 'invoke' | 'toggle' | 'select' | 'expand' | 'collapse' | 'open' | 'show' | 'write' | 'append' | 'number' | 'default'

/** What computer use needs of a system. Elements are meant by their place in the last `read`. */
export interface Desktop {
  /** Front to back. */
  windows(): Promise<Window[]>
  /** The elements of a window, at most `max`, each before its children. */
  read(window: number, max: number): Promise<RawNode[]>
  /** False: the element cannot do it. */
  act(at: number, what: Act, text?: string): Promise<boolean>
  scroll(at: number, across: number, down: number, pages: number): Promise<void>
  foreground(): Promise<number>
  raise(window: number): Promise<void>
  /** False: Windows did not take them. */
  keys(strokes: readonly Stroke[]): Promise<boolean>
  /** `elsewhere`: another program's window is at that point. */
  click(window: number, x: number, y: number): Promise<'ok' | 'blocked' | 'elsewhere'>
  /** Save a picture; returns its size. */
  capture(window: number, file: string): Promise<[width: number, height: number]>
}

const LIMIT_MS = 30_000
const ASSEMBLIES = 'UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing,Accessibility'

const shell = new PowerShell(() => `Add-Type -ReferencedAssemblies ${ASSEMBLIES} -TypeDefinition ${quote(resourceText('computer/desktop.cs'))}`)

async function call(method: string, ...args: (string | number)[]): Promise<string> {
  const list = args.map((arg) => (typeof arg === 'number' ? String(arg) : quote(arg))).join(', ')
  try {
    return await shell.run(`[CosmoDesktop]::${method}(${list})`, LIMIT_MS)
  } catch (e) {
    const { kind, message } = e as PowerShellError
    // PowerShell wraps what a method throws: `Exception calling "Read" with "2" argument(s): "…"`.
    throw new MethodError(kind === 'timed_out' ? 'timeout' : 'accessibility_error', /: "([^]*)"$/.exec(message)?.[1] ?? message)
  }
}

/** Ends the program that acts, whatever it is doing. */
export const stopDesktop = (): void => shell.stop()

/** Windows, through UI Automation. */
export const windowsDesktop: Desktop = {
  windows: async () => rows(await call('Windows')).map(parseWindow),
  read: async (window, max) => rows(await call('Read', window, max)).map(parseNode),
  act: async (at, what, text = '') => (await call('Act', at, what, text)) === 'True',
  scroll: async (at, across, down, pages) => void (await call('Scroll', at, across, down, pages)),
  foreground: async () => Number(await call('Foreground')),
  raise: async (window) => void (await call('Raise', window)),
  keys: async (strokes) => (await call('Keys', strokes.map((s) => `${s.key},${s.scan},${s.flags}`).join(';'))) === 'True',
  click: async (window, x, y) => (await call('Click', window, x, y)) as 'ok' | 'blocked' | 'elsewhere',
  async capture(window, file) {
    const [width, height] = (await call('Capture', window, file)).split('\t').map(Number)
    return [width!, height!]
  }
}

const ESCAPES: Record<string, string> = { t: '\t', r: '\r', n: '\n', '\\': '\\' }

/** Lines of fields with tabs between them, as `Row` in desktop.cs writes them. */
export const rows = (text: string): string[][] =>
  text.split('\n').filter(Boolean).map((line) => line.split('\t').map((field) => field.replace(/\\(.)/g, (_, c: string) => ESCAPES[c] ?? c)))

function parseWindow(f: string[]): Window {
  const [id, pid, left, top, right, bottom, minimized] = f.map(Number) as [number, number, number, number, number, number, number]
  return { id, pid, left, top, right, bottom, minimized: minimized === 1, title: f[7] ?? '', path: f[8] ?? '' }
}

const ACTIONS: Record<string, string[]> = { i: ['Invoke'], t: ['Toggle'], s: ['Select'], e: ['Expand', 'Collapse'], v: ['ScrollToVisible'] }
const TAKES: Record<string, RawNode['takes'][number]> = { w: 'text', n: 'number', c: 'scroll' }

export function parseNode(f: string[]): RawNode {
  const [depth, children, kind, own, disabled, abilities, left, top, right, bottom, name, value] = f
  const letters = [...(abilities ?? '')]
  return {
    depth: Number(depth),
    children: Number(children),
    role: own || roleOf(kind ?? ''),
    name: name ?? '',
    value: value ?? '',
    disabled: disabled === '1',
    actions: letters.flatMap((letter) => ACTIONS[letter] ?? []),
    takes: letters.flatMap((letter) => TAKES[letter] ?? []),
    rect: [Number(left), Number(top), Number(right), Number(bottom)]
  }
}

/** The name of a control type in English, whatever the user's language: `CheckBox` is a check box. */
const roleOf = (kind: string): string => kind.replace(/(?<=[a-z])(?=[A-Z])/g, ' ').toLowerCase() || 'unknown'
